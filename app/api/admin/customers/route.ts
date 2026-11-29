import { NextResponse } from 'next/server'
import { requireStoreAdmin } from '@/lib/admin'

export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const [{ data: profiles, error: profileError }, { data: authData, error: authError }] = await Promise.all([
      service.from('profiles').select('id,full_name,phone,role,created_at').eq('role', 'customer').order('created_at', { ascending: false }).limit(200),
      service.auth.admin.listUsers({ page: 1, perPage: 200 }),
    ])
    if (profileError) throw profileError
    if (authError) throw authError
    const ids = (profiles ?? []).map((profile) => profile.id)
    const { data: orders, error: orderError } = ids.length ? await service.from('orders').select('user_id,total_amount,payment_status,payment_method,created_at').in('user_id', ids).order('created_at', { ascending: false }).limit(5000) : { data: [], error: null }
    if (orderError) throw orderError
    const authUsers = new Map((authData.users ?? []).map((user) => [user.id, user.email ?? '']))
    const totals = new Map<string, { count: number; spent: number; latestOrder: string | null }>()
    for (const order of orders ?? []) {
      if (!order.user_id) continue
      const current = totals.get(order.user_id) ?? { count: 0, spent: 0, latestOrder: null }
      current.count += 1
      if (order.payment_status === 'approved' && order.payment_method === 'simulation') current.spent += Number(order.total_amount)
      current.latestOrder ??= order.created_at
      totals.set(order.user_id, current)
    }
    const customers = (profiles ?? []).map((profile) => ({ ...profile, email: authUsers.get(profile.id) ?? '', ...(totals.get(profile.id) ?? { count: 0, spent: 0, latestOrder: null }) }))
    return NextResponse.json(customers, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar os clientes.' }, { status: 500 })
  }
}
