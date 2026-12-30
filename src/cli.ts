#!/usr/bin/env node

import { createRequire } from 'node:module'
import { Command, InvalidArgumentError } from 'commander'
import {
  CACHE_TTL_MS,
  cacheCounts,
  cacheDirectory,
  cooldownUntil,
} from './cache/index.js'
import { getProduct, searchCatalog } from './catalog/index.js'
import { ColesError, type Product } from './product/index.js'
import {
  MAX_QUERY_LENGTH,
  MAX_SEARCH_PAGE,
  PRICE_CONTEXT,
  providerMode,
  SOURCE,
} from './provider/index.js'

interface GlobalOptions {
  json?: boolean
  offline?: boolean
}

interface SearchFlags {
  page: number
  limit: number
  specials?: boolean
}

interface OutputMetadata {
  fetchedAt: string
  cache: { status: string }
}

const { version } = createRequire(import.meta.url)('../package.json')
const AUD = new Intl.NumberFormat('en-AU', {
  style: 'currency',
  currency: 'AUD',
})
const program = new Command()
  .name('coles')
  .description('Search Coles Australia and look up product prices and labels')
  .version(version)
  .option('--json', 'Write JSON to stdout')
  .option('--offline', 'Use local cache only, including stale records')

program
  .command('search')
  .description('Search one catalogue page')
  .argument('<query>', 'product name or search keywords')
  .option('--page <n>', `page number (1–${MAX_SEARCH_PAGE})`, parsePage, 1)
  .option('--limit <n>', 'maximum displayed products (1–200)', parseLimit, 20)
  .option('--specials', 'show specials on the fetched page')
  .action(async (query: string, flags: SearchFlags, command: Command) => {
    const options = command.optsWithGlobals<GlobalOptions>()
    const trimmed = query.trim()
    if (trimmed.length === 0 || [...trimmed].length > MAX_QUERY_LENGTH) {
      throw new ColesError(
        'INVALID_QUERY',
        `Enter a search query of 1–${MAX_QUERY_LENGTH} characters.`,
      )
    }
    const result = await searchCatalog({
      query: trimmed,
      page: flags.page,
      limit: flags.limit,
      specials: Boolean(flags.specials),
      offline: Boolean(options.offline),
    })
    if (options.json) return printJson(result)
    printMetadata(result)
    console.log(
      `Page ${result.pagination.page} · ${result.pagination.total} total matches`,
    )
    if (result.products.length === 0)
      console.log('No matching products on this page.')
    for (const product of result.products) console.log(formatProduct(product))
    if (result.pagination.hasMore && flags.page < MAX_SEARCH_PAGE)
      console.log(`Next page: --page ${flags.page + 1}`)
  })

program
  .command('details')
  .description('Look up a Coles product by ID')
  .argument('<product-id>', 'numeric Coles product ID')
  .action(async (id: string, _flags: object, command: Command) => {
    const options = command.optsWithGlobals<GlobalOptions>()
    if (!/^[1-9]\d{0,19}$/.test(id))
      throw new ColesError('INVALID_ID', 'Enter a numeric Coles product ID.')
    const result = await getProduct({ id, offline: Boolean(options.offline) })
    if (options.json) return printJson(result)
    printMetadata(result)
    if (result.recordType === 'search-summary')
      console.log(
        'Cached search summary. Run details online to fetch the full label.',
      )
    console.log(formatProduct(result.product))
    printLabel(result.product)
  })

program
  .command('status')
  .description('Show local cache and provider cooldown')
  .action(async (_flags: object, command: Command) => {
    const options = command.optsWithGlobals<GlobalOptions>()
    const [entries, until] = await Promise.all([cacheCounts(), cooldownUntil()])
    const untilIso = until === null ? null : new Date(until).toISOString()
    const result = {
      source: SOURCE,
      priceContext: PRICE_CONTEXT,
      cache: { directory: cacheDirectory(), ttlMs: CACHE_TTL_MS, entries },
      cooldown: {
        mode: providerMode(),
        active: until !== null,
        until: untilIso,
      },
    }
    if (options.json) return printJson(result)
    console.log(`Cache: ${result.cache.directory}`)
    console.log(
      `Cached: ${entries.search} search pages, ${entries.summary} product summaries, ${entries.details} full details`,
    )
    console.log(
      `Omkar ${result.cooldown.mode} cooldown: ${untilIso ? `until ${untilIso}` : 'inactive'}`,
    )
  })

try {
  await program.parseAsync()
} catch (error) {
  if (error instanceof ColesError) {
    console.error(`${error.code}: ${error.message}`)
  } else {
    console.error('CLI_ERROR: The command could not complete.')
  }
  process.exitCode = 1
}

function parsePage(value: string): number {
  return parseBoundedInteger(value, MAX_SEARCH_PAGE)
}

function parseLimit(value: string): number {
  return parseBoundedInteger(value, 200)
}

function parseBoundedInteger(value: string, maximum: number): number {
  const number = Number(value)
  if (!/^\d+$/.test(value) || number < 1 || number > maximum) {
    throw new InvalidArgumentError(`Enter an integer from 1 to ${maximum}.`)
  }
  return number
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2))
}

function printMetadata(result: OutputMetadata): void {
  console.log(
    `Coles Burwood East online prices in AUD (store ${PRICE_CONTEXT.storeId}) · Omkar · ${result.fetchedAt} · cache ${result.cache.status}`,
  )
}

function formatProduct(product: Product): string {
  const brand = product.brand ? `${product.brand} ` : ''
  const pack = product.packSize ? ` · ${product.packSize}` : ''
  const price =
    product.price === null ? 'Price unavailable' : AUD.format(product.price)
  let line = `${product.id}  ${brand}${product.name}${pack}  ${price}`
  const unit = product.unitPrice
  if (unit?.text) {
    line += ` · ${unit.text}`
  } else if (
    unit &&
    unit.amount !== null &&
    unit.quantity !== null &&
    unit.unit
  ) {
    line += ` · ${AUD.format(unit.amount)} / ${unit.quantity} ${unit.unit}`
  }
  const promotion = product.promotion
  if (!promotion) return line
  for (const part of new Set([
    promotion.label,
    promotion.savings,
    promotion.terms,
  ])) {
    if (part) line += ` · ${part}`
  }
  if (promotion.wasPrice !== null)
    line += ` · was ${AUD.format(promotion.wasPrice)}`
  if (!promotion.label && !promotion.savings && !promotion.terms) {
    line += ` · ${promotion.specialType ?? promotion.type ?? 'Online special'}`
  }
  if (!promotion.terms && promotion.multibuy)
    line += ` · ${JSON.stringify(promotion.multibuy)}`
  return line
}

function printLabel(product: Product): void {
  if (product.url) console.log(product.url)
  if (product.ingredients) console.log(`Ingredients: ${product.ingredients}`)
  if (product.allergens) console.log(`Allergens: ${product.allergens}`)
  const nutrition = product.nutrition
  if (!nutrition) return
  if (nutrition.servingSize)
    console.log(`Serving size: ${nutrition.servingSize}`)
  if (nutrition.servingsPerPack)
    console.log(`Servings per pack: ${nutrition.servingsPerPack}`)
  printNutrients('Per serving', nutrition.perServing)
  printNutrients(nutrition.per100Label ?? 'Per 100 g or mL', nutrition.per100)
  if (nutrition.dailyIntakeNote) console.log(nutrition.dailyIntakeNote)
}

function printNutrients(
  label: string,
  rows: NonNullable<Product['nutrition']>['perServing'],
): void {
  if (!rows?.length) return
  console.log(label)
  for (const row of rows) {
    const dailyIntake = row.dailyIntake ? ` (${row.dailyIntake})` : ''
    console.log(`  ${row.name}: ${row.value ?? 'unavailable'}${dailyIntake}`)
  }
}
