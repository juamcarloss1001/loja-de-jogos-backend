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
  categories?: { name: string; slug: string } | null
  available_count?: number
}

export type Category = { id: string; name: string; slug: string }
export type CartLine = { id: string; quantity: number; product: Product; available_count: number }

export const formatBRL = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value)
