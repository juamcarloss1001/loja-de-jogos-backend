import { getApiIndex } from '@/lib/api-index'

export const dynamic = 'force-dynamic'

export async function GET() {
  return getApiIndex()
}
