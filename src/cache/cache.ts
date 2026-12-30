import { createHash, randomUUID } from 'node:crypto'
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { ColesError, type Product, type SearchPage } from '../product/index.js'
import { PRICE_CONTEXT, providerMode, SOURCE } from '../provider/index.js'

interface CacheContents {
  search: SearchPage
  summary: Product
  details: Product
}

export interface CacheEntry<Payload> {
  fetchedAt: string
  payload: Payload
}

type CacheKind = keyof CacheContents
type CacheDirectory = CacheKind | 'cooldown-local' | 'cooldown-hosted'

export const CACHE_TTL_MS = {
  search: 300_000,
  summary: 300_000,
  details: 1_800_000,
} as const

export function cacheDirectory(): string {
  const localCache =
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const userCache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const defaultRoot = process.platform === 'win32' ? localCache : userCache
  const root = process.env.COLES_CACHE_DIR || join(defaultRoot, 'coles-cli')
  return resolve(
    root,
    'v1',
    SOURCE.provider,
    PRICE_CONTEXT.country,
    PRICE_CONTEXT.storeId,
  )
}

export async function readCache<Kind extends CacheKind>(
  kind: Kind,
  key: string,
): Promise<CacheEntry<CacheContents[Kind]> | null> {
  const path = cachePath(kind, key)
  try {
    const entry = JSON.parse(await readFile(path, 'utf8'))
    if (
      typeof entry?.fetchedAt !== 'string' ||
      !Number.isFinite(Date.parse(entry.fetchedAt)) ||
      !entry.payload
    ) {
      throw new Error('Invalid cache entry')
    }
    return entry
  } catch (error) {
    if (isMissing(error)) return null
    throw new ColesError(
      'CACHE_ERROR',
      `Could not read cache entry ${path}. Remove the entry and try again.`,
    )
  }
}

export async function writeCache<Kind extends CacheKind>({
  kind,
  key,
  entry,
}: {
  kind: Kind
  key: string
  entry: CacheEntry<CacheContents[Kind]>
}): Promise<void> {
  await writeEntry(kind, cachePath(kind, key), JSON.stringify(entry))
}

export function isStale(entry: CacheEntry<unknown>, kind: CacheKind): boolean {
  return Date.now() >= Date.parse(entry.fetchedAt) + CACHE_TTL_MS[kind]
}

export async function cooldownUntil(): Promise<number | null> {
  const files = await listCacheFiles(`cooldown-${providerMode()}`)
  let until = Date.now()
  let isActive = false
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue
    const deadline = Number.parseInt(file, 10)
    if (deadline <= until || deadline > 8.64e15) continue
    until = deadline
    isActive = true
  }
  return isActive ? until : null
}

export async function recordCooldown(until: number): Promise<void> {
  const kind = `cooldown-${providerMode()}` as const
  const directory = join(cacheDirectory(), kind)
  // Separate deadline files keep concurrent responses from shortening a cooldown.
  await writeEntry(kind, join(directory, `${until}.json`), '{}')
  const files = await listCacheFiles(kind)
  const now = Date.now()
  const expired = files.filter(
    (file) => /^\d+\.json$/.test(file) && Number.parseInt(file, 10) <= now,
  )
  await Promise.all(
    expired.map((file) => rm(join(directory, file), { force: true })),
  )
}

export async function cacheCounts(): Promise<Record<CacheKind, number>> {
  const [search, summary, details] = await Promise.all([
    listCacheFiles('search'),
    listCacheFiles('summary'),
    listCacheFiles('details'),
  ])
  return {
    search: search.length,
    summary: summary.length,
    details: details.length,
  }
}

function cachePath(kind: CacheKind, key: string): string {
  const file = createHash('sha256').update(key).digest('hex')
  return join(cacheDirectory(), kind, `${file}.json`)
}

async function writeEntry(
  kind: CacheDirectory,
  path: string,
  body: string,
): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await mkdir(join(cacheDirectory(), kind), { recursive: true })
    await writeFile(temporary, body, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } catch {
    await rm(temporary, { force: true })
    throw new ColesError(
      'CACHE_ERROR',
      `Could not write ${path}. Check the cache directory permissions.`,
    )
  }
}

async function listCacheFiles(kind: CacheDirectory): Promise<string[]> {
  const directory = join(cacheDirectory(), kind)
  try {
    const files = await readdir(directory, { withFileTypes: true })
    return files
      .filter((file) => file.isFile() && file.name.endsWith('.json'))
      .map((file) => file.name)
  } catch (error) {
    if (isMissing(error)) return []
    throw new ColesError(
      'CACHE_ERROR',
      `Could not list ${directory}. Check the cache directory permissions.`,
    )
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
