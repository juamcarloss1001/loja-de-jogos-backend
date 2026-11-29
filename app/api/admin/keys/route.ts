import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStoreAdmin } from '@/lib/admin'

const inputSchema = z.object({ productId: z.string().uuid(), keys: z.array(z.string().trim().min(5).max(180)).min(1).max(500) })
const fail = (message: string, status = 400) => NextResponse.json({ error: message }, { status })

export async function GET(request: Request) {
  try {
    const { service } = await requireStoreAdmin()
    const productId = new URL(request.url).searchParams.get('productId')
    let query = service.from('game_keys').select('id,product_id,key_value,status,reserved_order_id,order_item_id,delivered_at,created_at,products(title)').order('created_at', { ascending: false }).limit(500)
    if (productId && z.string().uuid().safeParse(productId).success) query = query.eq('product_id', productId)
    const { data, error } = await query
    if (error) throw error
    return NextResponse.json(data ?? [], { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return fail('Não foi possível carregar as chaves.', 500)
  }
}

export async function POST(request: Request) {
  try {
    const { user, service } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    const parsed = inputSchema.safeParse(body)
    if (!parsed.success) return fail('Informe o jogo e pelo menos uma chave válida.')
    const uniqueKeys = [...new Set(parsed.data.keys.map((key) => key.trim()).filter(Boolean))]
    const rows = uniqueKeys.map((key_value) => ({ product_id: parsed.data.productId, key_value, status: 'available' }))
    const { data, error } = await service.from('game_keys').insert(rows).select('id')
    if (error) return fail('Uma ou mais chaves já existem ou não puderam ser adicionadas.', 409)
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'game_keys_added', entity_type: 'product', entity_id: parsed.data.productId, details: { quantity: data?.length ?? 0 } })
    return NextResponse.json({ added: data?.length ?? 0 }, { status: 201 })
  } catch {
    return fail('Não foi possível cadastrar as chaves.', 500)
  }
}

export async function DELETE(request: Request) {
  try {
    const { user, service } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    if (!z.string().uuid().safeParse(body?.id).success) return fail('Chave inválida.')
    const { data, error } = await service.from('game_keys').delete().eq('id', body.id).eq('status', 'available').select('id,product_id').maybeSingle()
    if (error) throw error
    if (!data) return fail('Só é possível remover chaves disponíveis.', 409)
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'game_key_deleted', entity_type: 'product', entity_id: data.product_id, details: { key_id: data.id } })
    return NextResponse.json({ deleted: true })
  } catch {
    return fail('Não foi possível remover a chave.', 500)
  }
}
