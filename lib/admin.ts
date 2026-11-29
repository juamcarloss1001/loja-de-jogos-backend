import 'server-only'
import { redirect } from 'next/navigation'
import { createSupabaseServer } from '@/lib/supabase/server'
import { createSupabaseService } from '@/lib/supabase/service'

export async function getCurrentUser() {
  const supabase = await createSupabaseServer()
  if (!supabase) return null
  const { data: { user } } = await supabase.auth.getUser()
  return user ?? null
}

export async function requireStoreAdmin() {
  const user = await getCurrentUser()
  if (!user) redirect('/entrar?next=/admin')

  const service = createSupabaseService()
  const { data: profile, error } = await service
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle()

  if (error || profile?.role !== 'admin') redirect('/')
  return { user, service }
}

export async function isStoreAdmin() {
  const user = await getCurrentUser()
  if (!user) return false
  const service = createSupabaseService()
  const { data } = await service.from('profiles').select('role').eq('id', user.id).maybeSingle()
  return data?.role === 'admin'
}
