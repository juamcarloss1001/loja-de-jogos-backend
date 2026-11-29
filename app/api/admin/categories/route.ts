import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStoreAdmin } from '@/lib/admin'

const schema = z.object({ name: z.string().trim().min(2).max(80), slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), is_active: z.boolean().optional() })
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const { data, error } = await service.from('categories').select('id,name,slug,is_active,created_at').order('name')
    if (error) throw error
    return NextResponse.json(data ?? [], { headers: { 'Cache-Control': 'no-store' } })
  } catch { return fail('Não foi possível carregar as categorias.', 500) }
}

export async function POST(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return fail('Confira o nome e o slug da categoria.')
    const { data, error } = await service.from('categories').insert(parsed.data).select('id,name,slug,is_active').single()
    if (error) return fail('Não foi possível criar a categoria. O nome ou slug pode já estar em uso.', 409)
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'category_created', entity_type: 'category', entity_id: data.id, details: { name: data.name } })
    return NextResponse.json(data, { status: 201 })
  } catch { return fail('Não foi possível criar a categoria.', 500) }
}

export async function PATCH(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    if (!z.string().uuid().safeParse(body?.id).success) return fail('Categoria inválida.')
    const parsed = schema.partial().safeParse(body.values)
    if (!parsed.success || !Object.keys(parsed.data).length) return fail('Informe as alterações da categoria.')
    const { data, error } = await service.from('categories').update(parsed.data).eq('id', body.id).select('id,name,slug,is_active').single()
    if (error) return fail('Não foi possível atualizar a categoria. O nome ou slug pode já estar em uso.', 409)
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'category_updated', entity_type: 'category', entity_id: data.id, details: { fields: Object.keys(parsed.data) } })
    return NextResponse.json(data)
  } catch { return fail('Não foi possível atualizar a categoria.', 500) }
}
