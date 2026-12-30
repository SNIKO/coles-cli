import assert from 'node:assert/strict'
import fixture from './coles.json' with { type: 'json' }

const scenario = process.env.COLES_TEST_RESPONSE
let requests = 0

process.on('exit', () => {
  const expected = scenario === 'offline' ? 0 : 1
  if (requests !== expected) {
    console.error(`Expected ${expected} request(s), got ${requests}`)
    process.exitCode = 98
  }
})

globalThis.fetch = async (url, options) => {
  requests += 1
  assert.notEqual(scenario, 'offline')
  const hosted = scenario === 'hosted' || scenario === 'auth'
  const origin = hosted
    ? 'https://coles-scraper.omkar.cloud'
    : 'http://127.0.0.1:18080'
  const path = hosted ? '/coles/products' : '/products'
  assert.equal(url.origin, origin)
  assert.equal(options.headers.get('API-Key'), hosted ? 'fixture-key' : null)
  assert.equal(options.method, 'GET')
  assert.equal(options.redirect, 'manual')
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(url.searchParams.get('store'), '584')

  switch (scenario) {
    case 'auth':
      return new Response(null, { status: 401 })
    case 'blocked':
      return new Response(null, { status: 403 })
    case 'challenge':
      return Response.json(
        {
          error: 'coles products/search failed: Incapsula challenge (HTTP 200)',
        },
        { status: 500 },
      )
    case 'rate-limited':
      return new Response(null, {
        status: 429,
        headers: { 'Retry-After': '180' },
      })
    case 'rate-limited-date':
      return new Response(null, {
        status: 429,
        headers: {
          'Retry-After': new Date(Date.now() + 180_000).toUTCString(),
        },
      })
    case 'missing':
      assert.equal(url.pathname, `${path}/details`)
      return new Response(null, { status: 404 })
    case 'invalid':
      return new Response('<html>Provider error</html>')
    case 'wrong-store':
      return Response.json({ store_id: '999' })
    case 'details': {
      assert.equal(url.pathname, `${path}/details`)
      const product = fixture.products.find(
        (row) => String(row.id) === url.searchParams.get('product'),
      )
      assert.ok(product)
      return Response.json({ ...product, ...fixture.label })
    }
    default: {
      assert.equal(url.pathname, `${path}/search`)
      assert.equal(url.searchParams.get('query'), 'rolled oats')
      const page = Number(url.searchParams.get('page'))
      assert.ok(page === 1 || page === 2)
      return Response.json({
        store_id: '584',
        products: fixture.products,
        current_page: page,
        per_page: 48,
        count: 90,
        total_pages: 2,
      })
    }
  }
}
