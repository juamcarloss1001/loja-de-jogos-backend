import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCartContext, getCartPayload } from '@/lib/cart-server'

const itemSchema = z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(20) })
const deleteSchema = z.object({ productId: z.string().uuid() })
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } })

function mutationError(message: string | undefined, fallback: string) {
  if (message?.includes('insufficient_inventory')) return json({ error: 'Não há chaves suficientes disponíveis para essa quantidade.' }, 409)
  if (message?.includes('product_unavailable')) return json({ error: 'Este jogo não está mais disponível.' }, 409)
  if (message?.includes('invalid_quantity')) return json({ error: 'Quantidade inválida.' }, 400)
  if (message?.includes('cart_unavailable')) return json({ error: 'Este carrinho expirou. Atualize a página e tente novamente.' }, 409)
  return json({ error: fallback }, 500)
}

export async function GET() {
  try {
    return json(await getCartPayload())
  } catch {
    return json({ error: 'Não foi possível carregar o carrinho.' }, 500)
  }
}

export async function POST(request: Request) {
  try {
    const parsed = itemSchema.safeParse(await request.json())
    if (!parsed.success) return json({ error: 'Dados do jogo inválidos.' }, 400)
    const context = await getCartContext(true)
    const { error } = await context.service.rpc('store_update_cart_item', {
      p_cart_id: context.cartId!,
      p_product_id: parsed.data.productId,
      p_quantity: parsed.data.quantity,
      p_operation: 'add',
    })
    if (error) return mutationError(error.message, 'Não foi possível adicionar o jogo ao carrinho.')
    return json(await getCartPayload(context))
  } catch {
    return json({ error: 'Não foi possível adicionar o jogo ao carrinho.' }, 500)
  }
}

export async function PATCH(request: Request) {
  try {
    const parsed = itemSchema.safeParse(await request.json())
    if (!parsed.success) return json({ error: 'Quantidade inválida.' }, 400)
    const context = await getCartContext(false)
    if (!context.cartId) return json({ error: 'Carrinho não encontrado.' }, 404)
    const { error } = await context.service.rpc('store_update_cart_item', {
      p_cart_id: context.cartId,
      p_product_id: parsed.data.productId,
      p_quantity: parsed.data.quantity,
      p_operation: 'set',
    })
    if (error) return mutationError(error.message, 'Não foi possível atualizar a quantidade.')
    return json(await getCartPayload(context))
  } catch {
    return json({ error: 'Não foi possível atualizar a quantidade.' }, 500)
  }
}

export async function DELETE(request: Request) {
  try {
    const parsed = deleteSchema.safeParse(await request.json())
    if (!parsed.success) return json({ error: 'Jogo inválido.' }, 400)
    const context = await getCartContext(false)
    if (!context.cartId) return json({ items: [], subtotal: 0, itemCount: 0 })
    const { error } = await context.service.rpc('store_update_cart_item', {
      p_cart_id: context.cartId,
      p_product_id: parsed.data.productId,
      p_quantity: 0,
      p_operation: 'remove',
    })
    if (error && !error.message.includes('product_unavailable')) return mutationError(error.message, 'Não foi possível remover o jogo.')
    return json(await getCartPayload(context))
  } catch {
    return json({ error: 'Não foi possível remover o jogo.' }, 500)
  }
}
