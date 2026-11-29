import { NextResponse } from 'next/server'
import { getStoreCatalog } from '@/lib/store-data'

export const dynamic = 'force-dynamic'

export async function GET() {
  const { products, categories, connected } = await getStoreCatalog()
  if (!connected) {
    return NextResponse.json({ error: 'Catálogo indisponível.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  const counts = {
    products: products.length,
    categories: categories.length,
    availableKeys: products.reduce((total, product) => total + (product.available_count ?? 0), 0),
  }

  return NextResponse.json({ counts, products, categories }, { headers: { 'Cache-Control': 'no-store' } })
}
