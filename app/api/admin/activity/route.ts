import { NextResponse } from 'next/server'
import { requireStoreAdmin } from '@/lib/admin'

export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const [{ data: activities, error }, { data: profiles }] = await Promise.all([
      service.from('activity_logs').select('id,actor_id,action,entity_type,entity_id,details,created_at').order('created_at', { ascending: false }).limit(100),
      service.from('profiles').select('id,full_name'),
    ])
    if (error) throw error
    const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.full_name ?? 'Administrador']))
    return NextResponse.json((activities ?? []).map((activity) => ({ ...activity, actor_name: activity.actor_id ? names.get(activity.actor_id) ?? 'Administrador' : 'Sistema' })), { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Não foi possível carregar as atividades.' }, { status: 500 })
  }
}
