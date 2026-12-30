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
  onCooldown: (until: number) => Promise<void>
}

export const SOURCE = {
  provider: 'omkar-coles',
  retailer: 'coles',
  apiVersion: 1,
} as const
export const PRICE_CONTEXT = {
  type: 'default-online',
  country: 'AU',
  currency: 'AUD',
  storeId: '584',
} as const

export const MAX_SEARCH_PAGE = 104
export const MAX_QUERY_LENGTH = 120

const HOSTED_API = 'https://coles-scraper.omkar.cloud/coles'
const TIMEOUT_MS = 120_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const DEFAULT_COOLDOWN_MS = 60_000
const AUD = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
})
const SPECIAL_TYPES = new Set([
  'SPECIAL',
  'DOWN',
  'MULTIBUY',
  'MULTI_BUY',
  'PERCENT_OFF',
  'HALF_PRICE',
])

export function providerMode(): 'local' | 'hosted' {
  return process.env.OMKAR_API_KEY?.trim() ? 'hosted' : 'local'
}

export async function fetchSearchPage(
  query: string,
  page: number,
  options: RequestOptions,
): Promise<SearchPage> {
  const data = await request('search', { query, page: String(page) }, options)
  const pageSize = nonnegative(data.per_page)
  const total = nonnegative(data.count)
  const pages = nonnegative(data.total_pages)
  if (
    data.current_page !== page ||
    !pageSize ||
    total === null ||
    pages === null ||
    !Array.isArray(data.products)
  ) {
    throw invalidResponse('search page')
  }
  return {
    page,
    pageSize,
    total,
    hasMore: page < pages,
    products: data.products.map(normalizeProduct),
  }
}

export async function fetchProduct(
  id: string,
  options: RequestOptions,
): Promise<Product> {
  const data = await request('details', { product: id }, options)
  const product = normalizeProduct(data)
  if (product.id !== id) {
    throw invalidResponse('product ID')
  }
  return product
}

async function request(
  endpoint: 'search' | 'details',
  query: Record<string, string>,
  options: RequestOptions,
): Promise<Record<string, unknown>> {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  const key = process.env.OMKAR_API_KEY?.trim()
  const base = key ? HOSTED_API : localApi()
  const url = new URL(`${base}/products/${endpoint}`)
  url.search = new URLSearchParams({
    ...query,
    store: PRICE_CONTEXT.storeId,
  }).toString()
  const headers = new Headers({ accept: 'application/json' })
  if (key) headers.set('API-Key', key)
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal,
    })
    await checkStatus({ response, endpoint, options })
    const data = record(await readJson(response))
    if (!data || productId(data.store_id) !== PRICE_CONTEXT.storeId) {
      throw invalidResponse('default online price context')
    }
    return data
  } catch (error) {
    if (error instanceof ColesError) throw error
    if (signal.aborted)
      throw new ColesError('TIMEOUT', 'The Omkar Coles request timed out.')
    if (!key)
      throw new ColesError(
        'NETWORK_ERROR',
        'Could not reach the local Omkar Coles Scraper. Start it and check COLES_LOCAL_PORT.',
      )
    throw new ColesError(
      'NETWORK_ERROR',
      'Could not reach Omkar Cloud. Check your connection and try again.',
    )
  }
}

function localApi(): string {
  const port = process.env.COLES_LOCAL_PORT?.trim() || '8000'
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new ColesError(
      'INVALID_CONFIG',
      'Set COLES_LOCAL_PORT to a port from 1 to 65535.',
    )
  }
  return `http://127.0.0.1:${port}`
}

async function checkStatus({
  response,
  endpoint,
  options,
}: {
  response: Response
  endpoint: 'search' | 'details'
  options: RequestOptions
}): Promise<void> {
  if (response.ok) return
  let isChallenge = false
  if (
    response.status === 500 &&
    response.headers.get('content-type')?.includes('application/json')
  ) {
    const error = record(await readJson(response))
    isChallenge = /incapsula challenge|imperva challenge/i.test(
      string(error?.error) ?? '',
    )
  } else {
    await response.body?.cancel()
  }
  const retryAfter = response.headers.get('retry-after')
  let until = Date.now() + DEFAULT_COOLDOWN_MS
  if (retryAfter !== null) until = parseRetryAfter(retryAfter, Date.now())
  if (response.status === 429 || retryAfter !== null) {
    await options.onCooldown(until)
  }
  if (response.status === 429) {
    throw new ColesError(
      'RATE_LIMITED',
      `Omkar rate limited the request. Retry after ${new Date(until).toISOString()}.`,
    )
  }
  if (response.status === 403 || isChallenge)
    throw new ColesError(
      'BLOCKED',
      'The Coles lookup was blocked by an access restriction.',
    )
  if (response.status === 401)
    throw new ColesError(
      'AUTH_REQUIRED',
      'Omkar rejected the API key. Check OMKAR_API_KEY.',
    )
  if (response.status === 402)
    throw new ColesError(
      'CREDITS_REQUIRED',
      'Omkar Cloud requires available calls for this request.',
    )
  if (response.status === 404 && endpoint === 'details')
    throw new ColesError('PRODUCT_NOT_FOUND', 'Coles product ID not found.')
  throw new ColesError(
    'UPSTREAM_ERROR',
    `Omkar returned HTTP ${response.status}. Check coles status before retrying.`,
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
  const id = productId(row?.id)
  const name = string(row?.name)
  if (!row || !id || !name) throw invalidResponse('product identity')
  const pricing = record(row.pricing)
  if (
    productId(row.store_id) !== PRICE_CONTEXT.storeId ||
    (pricing && pricing.currency !== PRICE_CONTEXT.currency)
  ) {
    throw invalidResponse('product price context')
  }
  const updatedAt = string(row.last_updated)
  const updatedTime = Date.parse(updatedAt ?? '')
  return {
    id,
    name,
    brand: string(row.brand),
    url: colesProductUrl(row.link),
    packSize: string(row.size),
    price: nonnegative(pricing?.price),
    unitPrice: normalizeUnitPrice(pricing?.unit_price),
    promotion: pricing ? normalizePromotion(pricing) : null,
    ingredients: string(row.ingredients),
    allergens: string(row.allergens),
    nutrition: normalizeNutrition(row.nutrition),
    upstreamUpdatedAt: Number.isFinite(updatedTime)
      ? new Date(updatedTime).toISOString()
      : null,
  }
}

function normalizeUnitPrice(value: unknown): UnitPrice | null {
  const raw = record(value)
  if (!raw) return null
  const text = string(raw.label)
  const match = text?.match(
    /^\$([\d.]+)\s*(?:\/|per)\s*(?:([\d.]+)\s*)?([a-z]+)$/i,
  )
  let quantity = nonnegative(raw.quantity)
  if (quantity === 0) quantity = null
  if (quantity === null && match)
    quantity = nonnegative(Number(match[2] ?? '1'))
  return {
    amount: nonnegative(raw.amount) ?? nonnegative(Number(match?.[1])),
    quantity,
    unit: (string(raw.unit) ?? string(match?.[3]))?.toLowerCase() ?? null,
    text,
  }
}

function normalizePromotion(row: Record<string, unknown>): Promotion | null {
  const type = string(row.promotion_type)
  const specialType = string(row.special_type)
  const terms = string(row.offer_description)
  const label = string(row.price_description)
  const wasPrice = nonnegative(row.was_price)
  const savingsAmount = nonnegative(row.save_amount)
  const savings =
    savingsAmount === null || savingsAmount === 0
      ? null
      : `Save ${AUD.format(savingsAmount)}`
  const multibuy = record(row.multi_buy)
  const price = nonnegative(row.price)
  const hasDiscount = price !== null && wasPrice !== null && wasPrice > price
  const isSpecial = SPECIAL_TYPES.has(type?.toUpperCase() ?? '')
  if (
    !isSpecial &&
    !specialType &&
    !terms &&
    !multibuy &&
    !hasDiscount &&
    row.is_online_only_special !== true
  )
    return null
  return { type, specialType, terms, label, wasPrice, savings, multibuy }
}

function normalizeNutrition(value: unknown): Nutrition | null {
  const raw = record(value)
  if (!raw || Object.keys(raw).length === 0) return null
  const panels = Array.isArray(raw.panels) ? raw.panels.map(record) : []
  const perServing = panels.find((panel) => panel?.basis === 'per_serving')
  const per100 = panels.find((panel) => panel?.basis === 'per_100g_ml')
  const servings = nonnegative(raw.servings_per_package)
  return {
    servingSize: string(raw.serving_size),
    servingsPerPack: servings === null ? null : String(servings),
    perServing: normalizeNutrients(perServing?.nutrients),
    per100: normalizeNutrients(per100?.nutrients),
    per100Label: string(per100?.title),
    dailyIntakeNote: null,
  }
}

function normalizeNutrients(value: unknown): Nutrient[] | null {
  if (!Array.isArray(value)) return null
  const nutrients: Nutrient[] = []
  for (const entry of value) {
    const row = record(entry)
    const name = string(row?.name)
    if (!row || !name) throw invalidResponse('nutrition row')
    const percentage = nonnegative(row.daily_intake_percent)
    nutrients.push({
      name,
      value: string(row.text),
      dailyIntake: percentage === null ? null : `${percentage}% DI`,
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
    `Omkar returned an invalid response (${part}).`,
  )
}
