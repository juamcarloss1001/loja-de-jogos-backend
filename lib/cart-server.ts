import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { cookies } from 'next/headers'
import { createSupabaseServer } from '@/lib/supabase/server'
import { createSupabaseService } from '@/lib/supabase/service'

const guestCookieName = 'nexus_guest_cart'

export async function getCartContext(createIfMissing = false) {
  const session = await createSupabaseServer()
  const { data: { user } } = session ? await session.auth.getUser() : { data: { user: null } }
  const cookieStore = await cookies()
  let token = cookieStore.get(guestCookieName)?.value

  if (!user && !token && createIfMissing) {
    token = randomBytes(32).toString('hex')
    cookieStore.set(guestCookieName, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
  }

  const guestHash = !user && token ? createHash('sha256').update(token).digest('hex') : null
  const service = createSupabaseService()
  let query = service.from('carts').select('id').eq('status', 'active')
  query = user ? query.eq('user_id', user.id) : guestHash ? query.eq('guest_token_hash', guestHash) : query.eq('id', '00000000-0000-0000-0000-000000000000')
  const { data: existing, error } = await query.limit(1).maybeSingle()
  if (error) throw error

  if (existing) return { service, cartId: existing.id as string, userId: user?.id ?? null, guestHash }
  if (!createIfMissing) return { service, cartId: null, userId: user?.id ?? null, guestHash }

  const { data: created, error: createError } = await service.from('carts').insert({
    user_id: user?.id ?? null,
    guest_token_hash: user ? null : guestHash,
    status: 'active',
  }).select('id').single()
  if (createError) throw createError
  return { service, cartId: created.id as string, userId: user?.id ?? null, guestHash }
}

export async function getCartPayload(context?: Awaited<ReturnType<typeof getCartContext>>) {
  const cartContext = context ?? await getCartContext(false)
  if (!cartContext.cartId) return { items: [], subtotal: 0, itemCount: 0 }

  const [{ data: lines, error }, { data: stockRows }] = await Promise.all([
    cartContext.service.from('cart_items').select('id,quantity,product:products(id,category_id,title,slug,description,platform,price,compare_at_price,cover_url,is_featured,is_active,created_at,categories(name,slug))').eq('cart_id', cartContext.cartId).order('created_at'),
    cartContext.service.rpc('store_cart_available_stock', { p_cart_id: cartContext.cartId }),
  ])
  if (error) throw error
  const stock = new Map<string, number>((stockRows ?? []).map((row: { product_id: string; available_count: number }) => [row.product_id, Number(row.available_count)]))
  const items = (lines ?? []).flatMap((line: any) => {
    const product = Array.isArray(line.product) ? line.product[0] : line.product
    if (!product || !product.is_active) return []
    return [{
      id: line.id,
      quantity: line.quantity,
      product: { ...product, price: Number(product.price), compare_at_price: product.compare_at_price === null ? null : Number(product.compare_at_price) },
      available_count: stock.get(product.id) ?? 0,
    }]
  })
  return {
    items,
    subtotal: items.reduce((sum: number, line: any) => sum + Number(line.product.price) * line.quantity, 0),
    itemCount: items.reduce((sum: number, line: any) => sum + line.quantity, 0),
  }
}
