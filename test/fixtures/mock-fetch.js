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
  assert.equal(options.headers.authorization, 'Bearer fixture-key')
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'manual')
  assert.ok(options.signal instanceof AbortSignal)
  const request = JSON.parse(options.body)

  switch (scenario) {
    case 'blocked':
      return new Response(null, { status: 403 })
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
      assert.equal(url, 'https://api.scavio.dev/api/v1/coles/product')
      return new Response(null, { status: 404 })
    case 'invalid':
      return new Response('<html>Provider error</html>')
    case 'wrong-store':
      return Response.json({ data: { ...fixture.context, store_used: 999 } })
    case 'details': {
      assert.equal(url, 'https://api.scavio.dev/api/v1/coles/product')
      const product = fixture.products.find(
        (row) => String(row.product_id) === request.product_id,
      )
      assert.ok(product)
      return Response.json({
        data: { ...fixture.context, ...product, ...fixture.label },
      })
    }
    default:
      assert.equal(url, 'https://api.scavio.dev/api/v1/coles/search')
      assert.equal(request.query, 'rolled oats')
      assert.ok(request.page === 1 || request.page === 2)
      return Response.json({
        data: {
          ...fixture.context,
          items: fixture.products,
          page: request.page,
          page_size: 48,
          total: 90,
          has_more: request.page === 1,
        },
      })
  }
}
