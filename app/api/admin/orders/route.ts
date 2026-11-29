import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStoreAdmin } from '@/lib/admin'

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const { data, error } = await service.from('orders').select('id,user_id,guest_token_hash,customer_name,customer_email,customer_phone,status,payment_status,payment_method,total_amount,created_at,order_items(id,product_title,platform,quantity,unit_price,line_total),payments(provider,provider_payment_id,preference_id,status,raw_status,amount)').order('created_at', { ascending: false }).limit(500)
    if (error) throw error
    return NextResponse.json(data ?? [], { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return fail('Não foi possível carregar os pedidos.', 500)
  }
}

export async function PATCH(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    const parsed = z.object({ id: z.string().uuid(), status: z.literal('cancelled') }).safeParse(body)
    if (!parsed.success) return fail('Ação inválida.')
    const { data: order } = await service.from('orders').select('payment_status,status').eq('id', parsed.data.id).maybeSingle()
    if (!order || order.payment_status !== 'pending' || order.status !== 'awaiting_payment') return fail('Somente pedidos pendentes podem ser cancelados.', 409)
    const { data: cancelled, error } = await service.rpc('cancel_store_order', { p_order_id: parsed.data.id })
    if (error) throw error
    if (!cancelled) return fail('O pedido não pôde ser cancelado.', 409)
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'admin_cancelled_order', entity_type: 'order', entity_id: parsed.data.id, details: {} })
    return NextResponse.json({ cancelled: true })
  } catch {
    return fail('Não foi possível cancelar o pedido.', 500)
  }
}
