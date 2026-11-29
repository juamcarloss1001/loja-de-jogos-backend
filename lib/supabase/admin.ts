import 'server-only'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createSupabaseServer } from '@/lib/supabase/server'

export function createAdminClient() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY
  if (!url || !serviceKey) throw new Error('A chave privada do Supabase não está configurada no servidor.')
  return createSupabaseClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
}

export async function requireAdmin() {
  const supabase = await createSupabaseServer()
  if (!supabase) return { error: 'Supabase não configurado', status: 503 as const }
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Acesso não autorizado', status: 401 as const }
  const { data: profile, error } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle()
  if (error || profile?.role !== 'admin') return { error: 'Permissão administrativa necessária', status: 403 as const }
  return { user, status: 200 as const }
}
