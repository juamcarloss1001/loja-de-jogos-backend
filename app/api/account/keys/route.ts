import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getCartContext } from '@/lib/cart-server'

export async function GET(request: Request) {
  try {
    const orderId = new URL(request.url).searchParams.get('orderId')
    if (!z.string().uuid().safeParse(orderId).success) return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 })
    const context = await getCartContext(false)
    if (!context.userId && !context.guestHash) return NextResponse.json({ error: 'Entre na sua conta para ver este pedido.' }, { status: 401 })
    let orderQuery = context.service.from('orders').select('id,status,payment_status').eq('id', orderId!)
    orderQuery = context.userId ? orderQuery.eq('user_id', context.userId) : orderQuery.eq('guest_token_hash', context.guestHash!)
    const { data: order, error: orderError } = await orderQuery.maybeSingle()
    if (orderError) throw orderError
    if (!order) return NextResponse.json({ error: 'Pedido não encontrado.' }, { status: 404 })
    if (order.payment_status !== 'approved' || order.status !== 'fulfilled') return NextResponse.json({ error: 'As chaves ficam disponíveis depois da conclusão da compra.' }, { status: 409 })

    const { data, error } = await context.service.from('game_keys').select('id,key_value,delivered_at,order_items(product_title,platform)').eq('reserved_order_id', order.id).eq('status', 'delivered').order('delivered_at')
    if (error) throw error
    return NextResponse.json({ keys: data ?? [] }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar as chaves.' }, { status: 500 })
  }
}
