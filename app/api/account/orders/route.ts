import { NextResponse } from 'next/server'
import { getCartContext } from '@/lib/cart-server'

export async function GET() {
  try {
    const context = await getCartContext(false)
    if (!context.userId && !context.guestHash) return NextResponse.json({ orders: [] }, { headers: { 'Cache-Control': 'no-store' } })
    let query = context.service.from('orders').select('id,status,payment_status,payment_method,total_amount,created_at,order_items(id,product_title,platform,quantity,line_total),payments(status,provider)').order('created_at', { ascending: false }).limit(50)
    query = context.userId ? query.eq('user_id', context.userId) : query.eq('guest_token_hash', context.guestHash!)
    const { data, error } = await query
    if (error) throw error
    return NextResponse.json({ orders: data ?? [] }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar seus pedidos.' }, { status: 500 })
  }
}
