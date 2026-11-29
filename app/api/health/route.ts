import { NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const supabase = await createSupabaseServer()
  if (!supabase) {
    return NextResponse.json({ service: 'NEXUS Store API', status: 'unavailable', database: 'not-configured' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  const { count, error } = await supabase.from('products').select('id', { count: 'exact', head: true }).eq('is_active', true)
  if (error) {
    return NextResponse.json({ service: 'NEXUS Store API', status: 'degraded', database: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  return NextResponse.json({ service: 'NEXUS Store API', status: 'online', database: 'connected', activeProducts: count ?? 0 }, { headers: { 'Cache-Control': 'no-store' } })
}
