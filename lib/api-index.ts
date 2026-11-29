import { NextResponse } from 'next/server'
import { getStoreCatalog } from '@/lib/store-data'

export async function getApiIndex() {
  const { products, categories, connected } = await getStoreCatalog()
  const availableKeyCount = products.reduce((total, product) => total + (product.available_count ?? 0), 0)

  return NextResponse.json({
    service: 'NEXUS Store API',
    status: 'online',
    database: 'Supabase PostgreSQL',
    links: {
      frontend: '/',
      backend: '/backend',
      catalog: '/api/catalog',
      cart: '/api/cart',
      adminPanel: '/admin',
    },
    catalogSummary: {
      connected,
      productCount: products.length,
      categoryCount: categories.length,
      availableKeyCount,
    },
    health: '/api/health',
    cart: {
      url: '/api/cart',
      methods: {
        GET: 'Consulta itens, subtotal e itemCount do carrinho atual.',
        POST: { description: 'Adiciona produto ao carrinho ou soma unidades existentes.', body: { productId: '<uuid>', quantity: 1 } },
        PATCH: { description: 'Define uma nova quantidade para um produto no carrinho.', body: { productId: '<uuid>', quantity: 2 } },
        DELETE: { description: 'Remove o produto do carrinho sem excluir o produto do catálogo.', body: { productId: '<uuid>' } },
      },
      inventoryNote: 'Adicionar ao carrinho reserva temporariamente as chaves por até 30 minutos; remover o item ou deixar a reserva expirar libera o estoque. A confirmação conclui a compra demonstrativa e entrega as chaves.'
    },
    resources: [
      { name: 'Produtos', url: '/api/admin/products', methods: ['GET', 'POST', 'PATCH', 'DELETE'], deleteBehavior: 'Arquivamento para preservar o histórico dos pedidos', access: 'Sessão de administrador' },
      { name: 'Categorias', url: '/api/admin/categories', methods: ['GET', 'POST', 'PATCH'], access: 'Sessão de administrador' },
      { name: 'Chaves digitais', url: '/api/admin/keys', methods: ['GET', 'POST', 'DELETE'], access: 'Sessão de administrador' },
    ],
    note: 'As rotas administrativas validam a sessão e a permissão de administrador antes de alterar dados.',
  }, { headers: { 'Cache-Control': 'no-store' } })
}
