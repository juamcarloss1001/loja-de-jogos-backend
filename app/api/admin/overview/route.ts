import { NextResponse } from 'next/server'
import { requireStoreAdmin } from '@/lib/admin'

export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const [{ data: rawMetrics, error: metricsError }, { data: orders, error: ordersError }, { data: activities, error: activitiesError }] = await Promise.all([
      service.rpc('store_admin_metrics'),
      service.from('orders').select('id,user_id,customer_name,customer_email,status,payment_status,payment_method,total_amount,created_at,order_items(id,product_title,platform,quantity,line_total),payments(provider,provider_payment_id,status,raw_status)').order('created_at', { ascending: false }).limit(12),
      service.from('activity_logs').select('id,actor_id,action,entity_type,entity_id,details,created_at').order('created_at', { ascending: false }).limit(8),
    ])
    if (metricsError) throw metricsError
    if (ordersError) throw ordersError
    if (activitiesError) throw activitiesError
    const profileIds = [...new Set((activities ?? []).map((activity) => activity.actor_id).filter(Boolean))]
    const { data: profiles } = profileIds.length ? await service.from('profiles').select('id,full_name').in('id', profileIds) : { data: [] }
    const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.full_name ?? 'Administrador']))
    const metrics = rawMetrics as Record<string, number>
    return NextResponse.json({
      metrics: { simulatedVolume: Number(metrics.simulated_volume ?? 0), totalOrders: Number(metrics.total_orders ?? 0), totalProducts: Number(metrics.total_products ?? 0), activeProducts: Number(metrics.active_products ?? 0), totalCustomers: Number(metrics.customers ?? 0), pendingOrders: Number(metrics.pending_orders ?? 0), completedOrders: Number(metrics.completed_orders ?? 0), availableKeys: Number(metrics.available_keys ?? 0) },
      orders: orders ?? [],
      activities: (activities ?? []).map((activity) => ({ ...activity, actor_name: activity.actor_id ? names.get(activity.actor_id) ?? 'Administrador' : 'Sistema' })),
    }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar o painel.' }, { status: 500 })
  }
}
