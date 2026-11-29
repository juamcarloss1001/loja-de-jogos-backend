import { NextResponse } from 'next/server'
import { createSupabaseServer } from '@/lib/supabase/server'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const code = url.searchParams.get('code')
  const destination = url.searchParams.get('next')
  const safeDestination = destination?.startsWith('/') && !destination.startsWith('//') ? destination : '/conta'
  const supabase = await createSupabaseServer()

  if (code && supabase) {
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(new URL(safeDestination, url.origin))
  }

  return NextResponse.redirect(new URL('/entrar?erro=callback', url.origin))
}
