import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

async function cacheFor(testContext) {
  const directory = await mkdtemp(join(tmpdir(), 'coles-test-'))
  testContext.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

function run(directory, scenario, ...args) {
  const invocation = spawnSync(
    process.execPath,
    ['--import', './test/fixtures/mock-fetch.js', './dist/cli.js', ...args],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        COLES_CACHE_DIR: directory,
        OMKAR_API_KEY: ['hosted', 'auth'].includes(scenario)
          ? 'fixture-key'
          : '',
        COLES_LOCAL_PORT: '18080',
        COLES_TEST_RESPONSE: scenario,
      },
    },
  )
  assert.ifError(invocation.error)
  return invocation
}

function success(invocation) {
  assert.equal(invocation.status, 0, invocation.stderr)
  assert.equal(invocation.stderr, '')
  return JSON.parse(invocation.stdout)
}

function failure(invocation, code) {
  assert.equal(invocation.status, 1, invocation.stderr)
  assert.equal(invocation.stdout, '')
  assert.ok(invocation.stderr.startsWith(`${code}: `), invocation.stderr)
}

test('search pages are reusable across limits and specials, and seed offline details', async (context) => {
  const directory = await cacheFor(context)
  const first = success(
    run(directory, 'search', 'search', 'rolled oats', '--limit', '1', '--json'),
  )
  assert.equal(first.cache.status, 'miss')
  assert.equal(first.source.provider, 'omkar-coles')
  assert.equal(first.priceContext.type, 'default-online')
  assert.equal(first.priceContext.storeId, '584')
  assert.equal(first.priceContext.currency, 'AUD')
  assert.equal(first.pagination.hasMore, true)
  assert.equal(first.pagination.fetchedCount, 2)
  assert.equal(first.products.length, 1)
  assert.deepEqual(first.products[0].unitPrice, {
    amount: 0.7,
    quantity: 100,
    unit: 'g',
    text: '$0.70/ 100g',
  })
  assert.equal(first.products[0].promotion.terms, 'Pick any 2 for $6')
  const special = success(
    run(directory, 'offline', '--json', 'search', 'rolled oats', '--specials'),
  )
  assert.equal(special.cache.status, 'hit')
  assert.equal(special.fetchedAt, first.fetchedAt)
  assert.equal(special.products.length, 1)
  const summary = success(
    run(directory, 'offline', 'details', '7654321', '--offline', '--json'),
  )
  assert.equal(summary.recordType, 'search-summary')
  assert.equal(summary.product.price, 0)
  assert.deepEqual(summary.product.unitPrice, {
    amount: 0,
    quantity: 1,
    unit: 'kg',
    text: '$0.00 / kg',
  })
  assert.equal(summary.product.ingredients, null)
  const pageTwo = success(
    run(directory, 'search', 'search', 'rolled oats', '--page', '2', '--json'),
  )
  assert.equal(pageTwo.pagination.page, 2)
  assert.equal(pageTwo.pagination.hasMore, false)
  const readable = run(
    directory,
    'offline',
    'search',
    'rolled oats',
    '--offline',
  )
  assert.equal(readable.status, 0, readable.stderr)
  assert.match(readable.stdout, /Pick any 2 for \$6/)
})

test('independent detail calls fetch labels, reuse full records and mark expired entries offline', async (context) => {
  const directory = await cacheFor(context)
  success(run(directory, 'search', 'search', 'rolled oats', '--json'))
  const first = success(
    run(directory, 'details', 'details', '1234567', '--json'),
  )
  const second = success(
    run(directory, 'details', 'details', '7654321', '--json'),
  )
  assert.equal(first.recordType, 'details')
  assert.equal(first.product.packSize, '500g')
  assert.match(first.product.url, /\/product\/.+-1234567$/)
  assert.equal(first.product.ingredients, 'Wholegrain oats')
  assert.equal(first.product.allergens, 'Contains gluten')
  assert.equal(first.product.nutrition.per100[0].value, '0 mg')
  assert.equal(first.product.upstreamUpdatedAt, '2026-12-14T01:00:00.000Z')
  assert.equal(second.product.price, 0)
  assert.equal(second.product.url, null)
  assert.ok(Number.isFinite(Date.parse(first.fetchedAt)))
  const cached = success(
    run(directory, 'offline', 'details', '1234567', '--json'),
  )
  assert.equal(cached.cache.status, 'hit')
  const status = success(run(directory, 'offline', 'status', '--json'))
  assert.deepEqual(status.cache.entries, { search: 1, summary: 2, details: 2 })
  for (const kind of ['search', 'details']) {
    const path = join(status.cache.directory, kind)
    for (const file of await readdir(path)) {
      const entryPath = join(path, file)
      const entry = JSON.parse(await readFile(entryPath, 'utf8'))
      await writeFile(
        entryPath,
        JSON.stringify({ ...entry, fetchedAt: '2020-01-01T00:00:00.000Z' }),
      )
    }
  }
  const stale = success(
    run(directory, 'offline', 'details', '1234567', '--offline', '--json'),
  )
  assert.equal(stale.cache.status, 'stale')
  assert.equal(stale.fetchedAt, '2020-01-01T00:00:00.000Z')
  const stalePage = success(
    run(directory, 'offline', 'search', 'rolled oats', '--offline', '--json'),
  )
  assert.equal(stalePage.cache.status, 'stale')
  const refreshed = success(
    run(directory, 'details', 'details', '1234567', '--json'),
  )
  assert.equal(refreshed.cache.status, 'miss')
})

test('offline misses, blocked requests, invalid responses and missing products stay distinct', async (context) => {
  const directory = await cacheFor(context)
  failure(
    run(directory, 'offline', 'details', '1234567', '--offline', '--json'),
    'CACHE_MISS',
  )
  failure(
    run(directory, 'offline', 'search', 'rolled oats', '--offline', '--json'),
    'CACHE_MISS',
  )
  failure(
    run(directory, 'blocked', 'search', 'rolled oats', '--json'),
    'BLOCKED',
  )
  failure(
    run(directory, 'challenge', 'search', 'rolled oats', '--json'),
    'BLOCKED',
  )
  failure(
    run(directory, 'invalid', 'search', 'rolled oats', '--json'),
    'INVALID_RESPONSE',
  )
  failure(
    run(directory, 'wrong-store', 'search', 'rolled oats', '--json'),
    'INVALID_RESPONSE',
  )
  failure(
    run(directory, 'missing', 'details', '1234567', '--json'),
    'PRODUCT_NOT_FOUND',
  )
})

test('the hosted free tier uses its own HTTPS route and API key', async (context) => {
  const directory = await cacheFor(context)
  failure(
    run(directory, 'auth', 'search', 'rolled oats', '--json'),
    'AUTH_REQUIRED',
  )
  const result = success(
    run(directory, 'hosted', 'search', 'rolled oats', '--json'),
  )
  assert.equal(result.cache.status, 'miss')
  assert.equal(result.products[0].id, '1234567')
})

for (const scenario of ['rate-limited', 'rate-limited-date']) {
  test(`${scenario} persists a cooldown across commands`, async (context) => {
    const directory = await cacheFor(context)
    const before = Date.now()
    failure(
      run(directory, scenario, 'search', 'rolled oats', '--json'),
      'RATE_LIMITED',
    )
    failure(
      run(directory, 'offline', 'details', '1234567', '--json'),
      'COOLDOWN',
    )
    failure(
      run(directory, 'offline', 'details', '1234567', '--offline', '--json'),
      'CACHE_MISS',
    )
    const status = success(run(directory, 'offline', 'status', '--json'))
    assert.equal(status.cooldown.active, true)
    assert.ok(Date.parse(status.cooldown.until) >= before + 179_000)
  })
}
