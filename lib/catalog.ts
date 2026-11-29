import 'server-only'
import { createSupabaseServer } from '@/lib/supabase/server'
import type { Category, Product } from '@/lib/types'

export async function getCatalog() {
  const supabase = await createSupabaseServer()
  if (!supabase) return { products: [] as Product[], categories: [] as Category[], configured: false }

  const [productsResult, categoriesResult, stockResult] = await Promise.all([
    supabase.from('products').select('id,category_id,title,slug,description,platform,price,compare_at_price,cover_url,is_featured,is_active,created_at,category:categories(id,name,slug)').eq('is_active', true).order('created_at', { ascending: false }),
    supabase.from('categories').select('id,name,slug').eq('is_active', true).order('name'),
    supabase.rpc('store_available_stock'),
  ])

  const stockByProduct = new Map<string, number>((stockResult.data ?? []).map((row: { product_id: string; available_count: number | string }) => [row.product_id, Number(row.available_count)]))
  const products = (productsResult.data ?? []).map((product) => ({
    ...product,
    price: Number(product.price),
    compare_at_price: product.compare_at_price === null ? null : Number(product.compare_at_price),
    category: Array.isArray(product.category) ? product.category[0] ?? null : product.category,
    available_count: stockByProduct.get(product.id) ?? 0,
  })) as Product[]

  return { products, categories: (categoriesResult.data ?? []) as Category[], configured: true }
}
