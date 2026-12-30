import {
  ColesError,
  type Nutrient,
  type Nutrition,
  type Product,
  type Promotion,
  type SearchPage,
  type UnitPrice,
} from '../product/index.js'

interface RequestOptions {
  key: string
  onCooldown: (until: number) => Promise<void>
}

export const SOURCE = {
  provider: 'scavio',
  retailer: 'coles',
  apiVersion: 1,
} as const
export const PRICE_CONTEXT = {
  type: 'default-online',
  country: 'AU',
  currency: 'AUD',
  storeId: '7674',
} as const

const API = 'https://api.scavio.dev/api/v1/coles'
const TIMEOUT_MS = 120_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const DEFAULT_COOLDOWN_MS = 60_000
const SPECIAL_TYPES = new Set([
  'SPECIAL',
  'DOWN',
  'MULTIBUY',
  'PERCENT_OFF',
  'HALF_PRICE',
])

export async function fetchSearchPage(
  query: string,
  page: number,
  options: RequestOptions,
): Promise<SearchPage> {
  const data = await request('search', { query, page }, options)
  const pageSize = nonnegative(data.page_size)
  const total = nonnegative(data.total)
  if (
    data.page !== page ||
    !pageSize ||
    total === null ||
    !Array.isArray(data.items) ||
    typeof data.has_more !== 'boolean'
  ) {
    throw invalidResponse('search page')
  }
  return {
    page,
    pageSize,
    total,
    hasMore: data.has_more,
    products: data.items.map(normalizeProduct),
  }
}

export async function fetchProduct(
  id: string,
  options: RequestOptions,
): Promise<Product> {
  const data = await request('product', { product_id: id }, options)
  const product = normalizeProduct(data)
  if (product.id !== id) {
    throw invalidResponse('product ID')
  }
  return product
}

async function request(
  endpoint: 'search' | 'product',
  body: object,
  options: RequestOptions,
): Promise<Record<string, unknown>> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  try {
    const response = await fetch(`${API}/${endpoint}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${options.key}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })
    await checkStatus({ response, endpoint, options })
    const bodyObject = record(await readJson(response))
    const data = record(bodyObject?.data)
    const storeId = productId(data?.store_used)
    if (
      data?.store !== 'coles' ||
      data.currency !== 'AUD' ||
      data.store_matches !== true ||
      storeId !== PRICE_CONTEXT.storeId
    ) {
      throw invalidResponse('default online price context')
    }
    return data
  } catch (error) {
    if (error instanceof ColesError) throw error
    if (signal.aborted)
      throw new ColesError('TIMEOUT', 'The Scavio request timed out.')
    throw new ColesError(
      'NETWORK_ERROR',
      'Could not complete the Scavio request. Check your connection and try again.',
    )
  }
}

async function checkStatus({
  response,
  endpoint,
  options,
}: {
  response: Response
  endpoint: 'search' | 'product'
  options: RequestOptions
}): Promise<void> {
  if (response.ok) return
  await response.body?.cancel()
  const retryAfter = response.headers.get('retry-after')
  let until = Date.now() + DEFAULT_COOLDOWN_MS
  if (retryAfter !== null) until = parseRetryAfter(retryAfter, Date.now())
  if (response.status === 429 || retryAfter !== null) {
    await options.onCooldown(until)
  }
  if (response.status === 429) {
    throw new ColesError(
      'RATE_LIMITED',
      `Scavio rate limited the request. Retry after ${new Date(until).toISOString()}.`,
    )
  }
  if (response.status === 403)
    throw new ColesError('BLOCKED', 'Scavio blocked the request (HTTP 403).')
  if (response.status === 401)
    throw new ColesError(
      'AUTH_REQUIRED',
      'Scavio rejected the API key. Check SCAVIO_API_KEY.',
    )
  if (response.status === 402)
    throw new ColesError(
      'CREDITS_REQUIRED',
      'Scavio requires credits for this request.',
    )
  if (response.status === 404 && endpoint === 'product')
    throw new ColesError('PRODUCT_NOT_FOUND', 'Coles product ID not found.')
  throw new ColesError(
    'UPSTREAM_ERROR',
    `Scavio returned HTTP ${response.status}. Check coles status before retrying.`,
  )
}

function parseRetryAfter(header: string, now: number): number {
  const value = header.trim()
  let until = Date.parse(value)
  if (/^\d+$/.test(value)) until = now + Number(value) * 1000
  if (!Number.isFinite(until) || until > 8.64e15)
    return now + DEFAULT_COOLDOWN_MS
  return Math.max(now, until)
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw invalidResponse('empty body')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    bytes += chunk.value.byteLength
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw invalidResponse('body exceeds 4 MiB')
    }
    body += decoder.decode(chunk.value, { stream: true })
  }
  try {
    return JSON.parse(body + decoder.decode())
  } catch {
    throw invalidResponse('expected JSON')
  }
}

function normalizeProduct(value: unknown): Product {
  const row = record(value)
  const id = productId(row?.product_id)
  const name = string(row?.name)
  if (!row || !id || !name) throw invalidResponse('product identity')
  const updatedAt = string(row.last_updated)
  const updatedTime = Date.parse(updatedAt ?? '')
  return {
    id,
    name,
    brand: string(row.brand),
    url: colesProductUrl(row.url),
    packSize: string(row.size),
    price: nonnegative(row.price),
    unitPrice: normalizeUnitPrice(row),
    promotion: normalizePromotion(row),
    ingredients: string(row.ingredients),
    allergens: string(row.allergens),
    nutrition: normalizeNutrition(row.nutrition),
    upstreamUpdatedAt: Number.isFinite(updatedTime)
      ? new Date(updatedTime).toISOString()
      : null,
  }
}

function normalizeUnitPrice(row: Record<string, unknown>): UnitPrice | null {
  const raw = record(row.unit_price)
  const text = string(row.unit_price_text)
  if (!raw && !text) return null
  const match = text?.match(
    /^\$([\d.]+)\s*(?:\/|per)\s*(?:([\d.]+)\s*)?([a-z]+)$/i,
  )
  let quantity = nonnegative(raw?.per_quantity)
  if (quantity === 0) quantity = null
  if (quantity === null && match)
    quantity = nonnegative(Number(match[2] ?? '1'))
  return {
    amount: nonnegative(raw?.price) ?? nonnegative(Number(match?.[1])),
    quantity,
    unit: (string(raw?.per_unit) ?? string(match?.[3]))?.toLowerCase() ?? null,
    text,
  }
}

function normalizePromotion(row: Record<string, unknown>): Promotion | null {
  const type = string(row.promotion_type)
  const specialType = string(row.special_type)
  const terms = string(row.offer_text)
  const label = string(row.price_text)
  const wasPrice = nonnegative(row.was_price)
  const savings = string(row.save_text)
  const multibuy = record(row.multibuy)
  const price = nonnegative(row.price)
  const hasDiscount = price !== null && wasPrice !== null && wasPrice > price
  const isSpecial = SPECIAL_TYPES.has(type?.toUpperCase() ?? '')
  if (
    !isSpecial &&
    !specialType &&
    !terms &&
    !multibuy &&
    !hasDiscount &&
    row.online_special !== true
  )
    return null
  return { type, specialType, terms, label, wasPrice, savings, multibuy }
}

function normalizeNutrition(value: unknown): Nutrition | null {
  const raw = record(value)
  if (!raw || Object.keys(raw).length === 0) return null
  return {
    servingSize: string(raw.serving_size),
    servingsPerPack: string(raw.servings_per_package),
    perServing: normalizeNutrients(raw.per_serving),
    per100: normalizeNutrients(raw.per_100),
    per100Label: string(raw.per_100_label),
    dailyIntakeNote: string(raw.daily_intake_note),
  }
}

function normalizeNutrients(value: unknown): Nutrient[] | null {
  if (!Array.isArray(value)) return null
  const nutrients: Nutrient[] = []
  for (const entry of value) {
    const row = record(entry)
    const name = string(row?.nutrient)
    if (!row || !name) throw invalidResponse('nutrition row')
    nutrients.push({
      name,
      value: string(row.value),
      dailyIntake: string(row.daily_intake),
    })
  }
  return nutrients
}

function colesProductUrl(value: unknown): string | null {
  const url = string(value)
  if (!url) return null
  const parsed = URL.parse(url)
  if (
    parsed?.origin !== 'https://www.coles.com.au' ||
    !parsed.pathname.startsWith('/product/')
  )
    return null
  return parsed.href
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function string(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  return value.trim()
}

function nonnegative(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return null
  return value
}

function productId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    return String(value)
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) return value
  return null
}

function invalidResponse(part: string): ColesError {
  return new ColesError(
    'INVALID_RESPONSE',
    `Scavio returned an invalid response (${part}).`,
  )
}
