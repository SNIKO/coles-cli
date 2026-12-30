import {
  type CacheEntry,
  cooldownUntil,
  isStale,
  readCache,
  recordCooldown,
  writeCache,
} from '../cache/index.js'
import { ColesError, type Product, type SearchPage } from '../product/index.js'
import {
  fetchProduct,
  fetchSearchPage,
  PRICE_CONTEXT,
  SOURCE,
} from '../provider/index.js'

interface SearchOptions {
  query: string
  page: number
  limit: number
  specials: boolean
  offline: boolean
}

interface DetailsOptions {
  id: string
  offline: boolean
}

type CacheStatus = 'miss' | 'hit' | 'stale'

export async function searchCatalog(options: SearchOptions) {
  const key = JSON.stringify([options.query, options.page])
  let entry = await readCache('search', key)
  let status: CacheStatus = 'miss'
  if (entry && (options.offline || !isStale(entry, 'search'))) {
    status = isStale(entry, 'search') ? 'stale' : 'hit'
  } else {
    if (options.offline)
      throw new ColesError(
        'CACHE_MISS',
        'No cached search page for that query and page number.',
      )
    entry = await cacheSearchPage(options, key)
  }
  const { products, page, pageSize, total, hasMore } = entry.payload
  const filtered = options.specials
    ? products.filter((product) => product.promotion !== null)
    : products
  return {
    ...metadata(entry, status),
    query: options.query,
    specialsOnly: options.specials,
    pagination: {
      page,
      pageSize,
      total,
      hasMore,
      fetchedCount: products.length,
    },
    products: filtered.slice(0, options.limit),
  }
}

export async function getProduct(options: DetailsOptions) {
  const entry = await readCache('details', options.id)
  if (entry && (options.offline || !isStale(entry, 'details'))) {
    const status = isStale(entry, 'details') ? 'stale' : 'hit'
    return {
      ...metadata(entry, status),
      recordType: 'details' as const,
      product: entry.payload,
    }
  }
  if (options.offline) {
    const summary = await readCache('summary', options.id)
    if (!summary)
      throw new ColesError(
        'CACHE_MISS',
        `No cached record for Coles product ${options.id}.`,
      )
    const status = isStale(summary, 'summary') ? 'stale' : 'hit'
    return {
      ...metadata(summary, status),
      recordType: 'search-summary' as const,
      product: summary.payload,
    }
  }
  const requestOptions = await getRequestOptions()
  const product = await fetchProduct(options.id, requestOptions)
  const fresh = { fetchedAt: new Date().toISOString(), payload: product }
  await writeCache({ kind: 'details', key: options.id, entry: fresh })
  return { ...metadata(fresh, 'miss'), recordType: 'details' as const, product }
}

async function cacheSearchPage(
  options: SearchOptions,
  key: string,
): Promise<CacheEntry<SearchPage>> {
  const requestOptions = await getRequestOptions()
  const payload = await fetchSearchPage(
    options.query,
    options.page,
    requestOptions,
  )
  const fetchedAt = new Date().toISOString()
  const products = new Map<string, Product>()
  for (const product of payload.products) products.set(product.id, product)
  await Promise.all(
    [...products.values()].map((product) =>
      writeCache({
        kind: 'summary',
        key: product.id,
        entry: { fetchedAt, payload: product },
      }),
    ),
  )
  const entry = { fetchedAt, payload }
  await writeCache({ kind: 'search', key, entry })
  return entry
}

async function getRequestOptions() {
  const until = await cooldownUntil()
  if (until !== null)
    throw new ColesError(
      'COOLDOWN',
      `Scavio cooldown active until ${new Date(until).toISOString()}. Try --offline for cached records.`,
    )
  const key = process.env.SCAVIO_API_KEY?.trim()
  if (!key)
    throw new ColesError(
      'AUTH_REQUIRED',
      'Set SCAVIO_API_KEY to fetch Coles data, or use --offline for cached results.',
    )
  return { key, onCooldown: recordCooldown }
}

function metadata(entry: CacheEntry<unknown>, status: CacheStatus) {
  return {
    source: SOURCE,
    fetchedAt: entry.fetchedAt,
    cache: { status },
    priceContext: PRICE_CONTEXT,
  }
}
