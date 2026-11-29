export type Category = { id: string; name: string; slug: string }

export type Product = {
  id: string
  category_id: string | null
  title: string
  slug: string
  description: string
  platform: string
  price: number
  compare_at_price: number | null
  cover_url: string | null
  is_featured: boolean
  is_active: boolean
  created_at: string
  category?: Category | null
  available_count: number
}

export type CartLine = {
  id: string
  product_id: string
  quantity: number
  product: Pick<Product, 'id' | 'title' | 'slug' | 'price' | 'cover_url' | 'platform' | 'available_count'>
}
