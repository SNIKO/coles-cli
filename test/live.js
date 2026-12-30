import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

assert.ok(
  process.env.SCAVIO_API_KEY?.trim(),
  'Set SCAVIO_API_KEY before running the live check.',
)
const directory = await mkdtemp(join(tmpdir(), 'coles-live-'))
try {
  const page = run('search', 'rolled oats', '--limit', '8')
  assert.equal(page.cache.status, 'miss')
  const products = [
    ...new Map(page.products.map((product) => [product.id, product])).values(),
  ]
  assert.ok(products.length >= 2, 'Expected at least two distinct products.')
  for (const row of products.slice(0, 2)) {
    const detail = run('details', row.id)
    assert.equal(detail.recordType, 'details')
    assert.equal(detail.product.id, row.id)
    assert.ok(detail.product.url)
    assert.ok(detail.product.packSize)
    assert.equal(typeof detail.product.price, 'number')
    assert.equal(typeof detail.product.unitPrice?.amount, 'number')
    console.log(
      `${detail.product.id} ${detail.product.name} (${detail.product.packSize}), ${detail.product.unitPrice.text}`,
    )
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}

function run(...args) {
  const invocation = spawnSync(
    process.execPath,
    ['dist/cli.js', ...args, '--json'],
    {
      encoding: 'utf8',
      env: { ...process.env, COLES_CACHE_DIR: directory },
      timeout: 125_000,
    },
  )
  assert.ifError(invocation.error)
  assert.equal(invocation.status, 0, invocation.stderr)
  const result = JSON.parse(invocation.stdout)
  assert.equal(result.source.provider, 'scavio')
  assert.deepEqual(result.priceContext, {
    type: 'default-online',
    country: 'AU',
    currency: 'AUD',
    storeId: '7674',
  })
  return result
}
