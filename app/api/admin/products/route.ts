import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStoreAdmin } from '@/lib/admin'

const productSchema = z.object({
  title: z.string().trim().min(2).max(140),
  slug: z.string().trim().min(2).max(160).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().max(5000).default(''),
  platform: z.string().trim().min(2).max(80),
  category_id: z.string().uuid().nullable().optional(),
  price: z.number().positive().max(99999.99),
  compare_at_price: z.number().positive().max(99999.99).nullable().optional(),
  is_featured: z.boolean().default(false),
  is_active: z.boolean().default(true),
  cover_url: z.string().url().nullable().optional(),
})
const fail = (message: string, status = 400) => NextResponse.json({ error: message }, { status })

export async function GET() {
  try {
    const { service } = await requireStoreAdmin()
    const [{ data: products, error }, { data: stock }] = await Promise.all([
      service.from('products').select('id,category_id,title,slug,description,platform,price,compare_at_price,cover_url,is_featured,is_active,created_at,categories(name)').order('created_at', { ascending: false }).limit(300),
      service.rpc('store_available_stock'),
    ])
    if (error) throw error
    const stockMap = new Map((stock ?? []).map((item: { product_id: string; available_count: number }) => [item.product_id, Number(item.available_count)]))
    return NextResponse.json((products ?? []).map((product: any) => ({ ...product, available_count: stockMap.get(product.id) ?? 0 })), { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return fail('Não foi possível carregar os produtos.', 500)
  }
}

export async function POST(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const form = await request.formData()
    const raw = {
      title: String(form.get('title') ?? ''),
      slug: String(form.get('slug') ?? ''),
      description: String(form.get('description') ?? ''),
      platform: String(form.get('platform') ?? ''),
      category_id: String(form.get('category_id') ?? '') || null,
      price: Number(form.get('price')),
      compare_at_price: String(form.get('compare_at_price') ?? '') ? Number(form.get('compare_at_price')) : null,
      is_featured: form.get('is_featured') === 'true',
      is_active: true,
    }
    const parsed = productSchema.safeParse(raw)
    if (!parsed.success) return fail('Confira os campos obrigatórios e os valores do produto.')

    let coverUrl: string | null = null
    const cover = form.get('cover')
    if (cover instanceof File && cover.size > 0) {
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(cover.type) || cover.size > 5 * 1024 * 1024) return fail('A capa deve ser JPG, PNG, WebP ou AVIF, com até 5 MB.')
      const bucket = 'game-covers'
      const { data: existingBucket } = await service.storage.getBucket(bucket)
      if (!existingBucket) {
        const { error: bucketError } = await service.storage.createBucket(bucket, { public: true, fileSizeLimit: '5MB', allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] })
        if (bucketError && !bucketError.message.toLowerCase().includes('already exists')) throw bucketError
      }
      const extension = cover.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
      const path = `${randomUUID()}.${extension}`
      const { error: uploadError } = await service.storage.from(bucket).upload(path, cover, { contentType: cover.type, upsert: false })
      if (uploadError) throw uploadError
      coverUrl = service.storage.from(bucket).getPublicUrl(path).data.publicUrl
    }

    const { data, error } = await service.from('products').insert({ ...parsed.data, cover_url: coverUrl }).select('id,title,slug').single()
    if (error) throw error
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'product_created', entity_type: 'product', entity_id: data.id, details: { title: data.title, slug: data.slug } })
    return NextResponse.json(data, { status: 201 })
  } catch {
    return fail('Não foi possível criar o produto. Verifique se o slug já está em uso.', 500)
  }
}

export async function PATCH(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    if (!body || typeof body.id !== 'string') return fail('Produto inválido.')
    const parsed = productSchema.partial().safeParse(body.values)
    if (!parsed.success || !Object.keys(parsed.data).length) return fail('Não há alterações válidas para salvar.')
    const { data, error } = await service.from('products').update({ ...parsed.data, updated_at: new Date().toISOString() }).eq('id', body.id).select('id,title,slug,is_active').single()
    if (error) throw error
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'product_updated', entity_type: 'product', entity_id: data.id, details: { fields: Object.keys(parsed.data) } })
    return NextResponse.json(data)
  } catch {
    return fail('Não foi possível atualizar o produto. Confira se o slug está disponível.', 500)
  }
}

export async function DELETE(request: Request) {
  try {
    const { service, user } = await requireStoreAdmin()
    const body = await request.json().catch(() => null)
    if (!z.string().uuid().safeParse(body?.id).success) return fail('Produto inválido.')
    const { data, error } = await service.from('products').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', body.id).select('id,title').single()
    if (error) throw error
    await service.from('activity_logs').insert({ actor_id: user.id, action: 'product_archived', entity_type: 'product', entity_id: data.id, details: { title: data.title } })
    return NextResponse.json({ archived: true })
  } catch {
    return fail('Não foi possível arquivar o produto.', 500)
  }
}
