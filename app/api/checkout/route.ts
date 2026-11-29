import { randomUUID } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCartContext, getCartPayload } from '@/lib/cart-server'

const checkoutSchema = z.object({
  confirmed: z.literal(true),
  idempotencyKey: z.string().uuid(),
}).strict()
const cookieName = 'nexus_checkout_attempt'
const response = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
const simulationEnabled = process.env.NODE_ENV !== 'production' || process.env.VERCEL_ENV === 'preview'

type DemoOrder = {
  orderId: string
  status: string
  paymentStatus: string
  totalAmount: number | string
  mode: 'simulation'
}

function setCheckoutCookie(result: NextResponse, key: string) {
  result.cookies.set(cookieName, key, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/checkout',
    maxAge: 60 * 60,
  })
  return result
}

export async function GET() {
  const cookieStore = await cookies()
  const cookieKey = cookieStore.get(cookieName)?.value
  const idempotencyKey = cookieKey && z.string().uuid().safeParse(cookieKey).success ? cookieKey : randomUUID()
  return setCheckoutCookie(response({ mode: 'simulation', simulationEnabled, idempotencyKey }), idempotencyKey)
}

export async function POST(request: Request) {
  if (!simulationEnabled) return response({ error: 'A compra demonstrativa está disponível apenas neste ambiente.' }, 503)

  const parsed = checkoutSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return response({ error: 'Atualize o checkout e tente novamente.' }, 400)

  const cookieStore = await cookies()
  if (cookieStore.get(cookieName)?.value !== parsed.data.idempotencyKey) {
    return response({ error: 'Sua sessão de compra expirou. Atualize o checkout e tente novamente.' }, 409)
  }

  try {
    const context = await getCartContext(false)
    if (!context.userId && !context.guestHash) return response({ error: 'Não foi possível validar este carrinho. Volte à loja e tente novamente.' }, 403)

    const simulationKey = `demo-${parsed.data.idempotencyKey}`
    const { data: existingOrder, error: existingOrderError } = await context.service
      .from('orders')
      .select('id,user_id,guest_token_hash,status,payment_status,payment_method,total_amount')
      .eq('idempotency_key', simulationKey)
      .maybeSingle()
    if (existingOrderError) throw existingOrderError

    if (existingOrder && (
      existingOrder.user_id !== context.userId ||
      existingOrder.guest_token_hash !== context.guestHash ||
      existingOrder.payment_method !== 'simulation'
    )) return response({ error: 'Não foi possível validar este pedido.' }, 403)

    let lines: { product_id: string; quantity: number }[] = []
    if (!existingOrder) {
      if (!context.cartId) return response({ error: 'Seu carrinho está vazio.' }, 400)
      const cart = await getCartPayload(context)
      if (cart.items.length === 0) return response({ error: 'Seu carrinho está vazio.' }, 400)
      if (cart.items.some((line) => line.available_count < line.quantity)) {
        return response({ error: 'O estoque mudou. Atualize as quantidades do carrinho antes de continuar.' }, 409)
      }
      lines = cart.items.map((line) => ({ product_id: line.product.id, quantity: line.quantity }))
    }

    let result: DemoOrder
    const createdOrder = await context.service.rpc('create_store_demo_order', {
      p_lines: lines,
      p_user_id: context.userId,
      p_guest_token_hash: context.guestHash,
      p_idempotency_key: parsed.data.idempotencyKey,
    })

    if (createdOrder.error?.code === '23505') {
      const { data: retryOrder, error: retryError } = await context.service
        .from('orders')
        .select('id,user_id,guest_token_hash,status,payment_status,payment_method,total_amount')
        .eq('idempotency_key', simulationKey)
        .maybeSingle()
      if (retryError) throw retryError
      if (!retryOrder || retryOrder.user_id !== context.userId || retryOrder.guest_token_hash !== context.guestHash || retryOrder.payment_method !== 'simulation') {
        return response({ error: 'Não foi possível validar este pedido.' }, 409)
      }
      result = {
        orderId: retryOrder.id,
        status: retryOrder.status,
        paymentStatus: retryOrder.payment_status,
        totalAmount: retryOrder.total_amount,
        mode: 'simulation',
      }
    } else if (createdOrder.error) {
      const message = createdOrder.error.message ?? ''
      if (message.includes('insufficient_inventory')) return response({ error: 'O estoque acabou para um dos jogos do carrinho.' }, 409)
      if (message.includes('product_unavailable')) return response({ error: 'Um dos jogos não está mais disponível.' }, 409)
      if (message.includes('invalid_order_lines')) return response({ error: 'Confira os itens do carrinho e tente novamente.' }, 400)
      if (message.includes('invalid_order_owner')) return response({ error: 'Não foi possível validar este pedido.' }, 403)
      throw createdOrder.error
    } else {
      result = createdOrder.data as DemoOrder
    }

    if (!result?.orderId || result.mode !== 'simulation' || result.status !== 'fulfilled' || result.paymentStatus !== 'approved') {
      return response({ error: 'Não foi possível concluir a compra. Confira o estoque e tente novamente.' }, 409)
    }

    if (context.cartId) {
      const { error: cartError } = await context.service
        .from('carts')
        .update({ status: 'converted', updated_at: new Date().toISOString() })
        .eq('id', context.cartId)
      if (cartError) throw cartError
    }

    const nextKey = randomUUID()
    return setCheckoutCookie(response({ ...result, idempotencyKey: nextKey }), nextKey)
  } catch {
    return response({ error: 'Não foi possível concluir a compra demonstrativa. Tente novamente em instantes.' }, 500)
  }
}
