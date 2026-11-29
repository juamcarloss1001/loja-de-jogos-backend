import 'server-only'
import { createSupabaseServer } from '@/lib/supabase/server'
import type { Category, Product } from '@/lib/store-types'

export async function getStoreCatalog() {
  const supabase = await createSupabaseServer()
  if (!supabase) return { products: [] as Product[], categories: [] as Category[], connected: false }

  const [{ data: productRows, error: productError }, { data: categoryRows }, { data: stockRows }, { data: rankRows }] = await Promise.all([
    supabase.from('products').select('id,category_id,title,slug,description,platform,price,compare_at_price,cover_url,is_featured,is_active,created_at,categories(name,slug)').eq('is_active', true).order('created_at', { ascending: false }).limit(200),
    supabase.from('categories').select('id,name,slug').eq('is_active', true).order('name'),
    supabase.rpc('store_available_stock'),
    supabase.rpc('store_sales_rank'),
  ])

  const stock = new Map<string, number>((stockRows ?? []).map((row: { product_id: string; available_count: number }) => [row.product_id, Number(row.available_count)]))
  const rank = new Map<string, number>((rankRows ?? []).map((row: { product_id: string; sold_count: number }) => [row.product_id, Number(row.sold_count)]))
  const products = ((productRows ?? []) as unknown as Product[]).map((product) => ({
    ...product,
    price: Number(product.price),
    compare_at_price: product.compare_at_price === null ? null : Number(product.compare_at_price),
    available_count: stock.get(product.id) ?? 0,
  }))

  return {
    products: productError ? [] : products,
    categories: (categoryRows ?? []) as Category[],
    connected: !productError,
    bestSellers: [...products].sort((a, b) => (rank.get(b.id) ?? 0) - (rank.get(a.id) ?? 0)).filter((product) => (rank.get(product.id) ?? 0) > 0),
  }
}
