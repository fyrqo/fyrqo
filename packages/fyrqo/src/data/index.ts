/**
 * `ctx.kv`, `ctx.db` and `ctx.files`: storage that portable server code uses, with the same
 * behaviour on the TS and Rust runtimes. Drivers: `memory` (KV), `sqlite` (KV and database) and
 * `fs` (files) on Bun, Node (22.5+) and Deno (2.2+), via `bun:sqlite` or `node:sqlite`; on
 * Cloudflare Workers, `cloudflare-kv` (Workers KV), `d1` (D1) and `r2` (R2), through a binding.
 * `kvCache` keeps the response cache in Workers KV.
 */

import { DATA_FILES_DIR } from '#config/defaults'
import type { DataOptions, DriverOptions } from '#spec'
import { bind } from './sqlite.ts'
import type { Database, FileStore, KvStore, RunResult, StoredFile } from './types.ts'
import { encode, expired, expiresAt } from './values.ts'

export {
  checksOnAccess,
  createData,
  createPubSub,
  type Data,
  type DriverInput,
  type DriverSource,
  type Drivers,
  deferredDb,
  deferredKv,
} from './drivers.ts'
export { memoryPubSub, type PubSub } from './pubsub.ts'
export { sqlite, sqliteKv } from './sqlite.ts'
export type { Database, FileStore, KvStore, RunResult, SqlStatement, StoredFile } from './types.ts'

/** `text()` and `json()` over a file's body stream. */
function readers(body: ReadableStream<Uint8Array>): Pick<StoredFile, 'text' | 'json'> {
  return {
    text: () => new Response(body).text(),
    json: <T>() => new Response(body).json() as Promise<T>,
  }
}

export type { DataOptions, DriverOptions }

/** The platform's bindings (Workers `env`), looked up when a store is used. */
export type Bindings = () => Record<string, unknown> | undefined

interface WorkersKvBinding {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options: { prefix?: string; cursor?: string }): Promise<{
    keys: { name: string }[]
    list_complete: boolean
    cursor?: string
  }>
}
interface R2Binding {
  get(key: string): Promise<{
    body: ReadableStream<Uint8Array>
    size: number
    httpEtag: string
    httpMetadata?: { contentType?: string }
  } | null>
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>
  delete(key: string): Promise<void>
  list(options: { prefix?: string; cursor?: string }): Promise<{
    objects: { key: string }[]
    truncated: boolean
    cursor?: string
  }>
}
interface D1Bound {
  all(): Promise<{ results: unknown[] }>
  run(): Promise<{ meta: D1Meta }>
}
interface D1Meta {
  changes?: number
  last_row_id?: number
}
interface D1Binding {
  prepare(sql: string): { bind(...values: unknown[]): D1Bound }
  batch(statements: D1Bound[]): Promise<{ meta: D1Meta }[]>
}

function binding<T>(bindings: Bindings, name: string | undefined, what: string): T {
  if (!name)
    throw new Error(`data.${what}: this driver needs \`binding\` (the Workers binding name)`)
  const b = bindings()?.[name]
  if (!b) throw new Error(`data.${what}: no binding named "${name}" (check wrangler.toml)`)
  return b as T
}

/** Workers KV: JSON values; `ttl` in seconds (KV's minimum is 60). */
export function cloudflareKv(bindings: Bindings, name?: string): KvStore {
  const kv = (): WorkersKvBinding => binding(bindings, name, 'kv')
  return {
    async get(key) {
      const text = await kv().get(key)
      return text === null ? null : JSON.parse(text)
    },
    async set(key, value, options) {
      await kv().put(key, encode(value), kvTtl(options?.ttl))
    },
    async delete(key) {
      await kv().delete(key)
    },
  }
}

const d1Result = (meta: D1Meta): RunResult => ({
  changes: meta.changes ?? 0,
  lastInsertRowid: meta.last_row_id ?? 0,
})

/** D1: rows as objects; `run` gives `{ changes, lastInsertRowid }`; `batch` is D1's own (atomic). */
export function d1(bindings: Bindings, name?: string): Database {
  const db = (): D1Binding => binding(bindings, name, 'db')
  const prepared = (sql: string, params: readonly unknown[] = []): D1Bound =>
    db()
      .prepare(sql)
      .bind(...bind(params))
  return {
    dialect: 'sqlite',
    async query<T>(sql: string, params: readonly unknown[] = []) {
      return (await prepared(sql, params).all()).results as T[]
    },
    async run(sql, params = []) {
      return d1Result((await prepared(sql, params).run()).meta)
    },
    async batch(statements) {
      if (statements.length === 0) return []
      const results = await db().batch(statements.map((s) => prepared(s.sql, s.params)))
      return results.map((r) => d1Result(r.meta))
    },
  }
}

/** Workers KV wants at least 60 s; no TTL (or a bad one) means none. */
const kvTtl = (ttl: number | undefined): { expirationTtl: number } | undefined =>
  ttl !== undefined && Number.isFinite(ttl) && ttl > 0
    ? { expirationTtl: Math.max(60, Math.ceil(ttl)) }
    : undefined

/** R2 needs a known length, so a stream is read into memory first. */
const bytes = async (
  body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
): Promise<ArrayBuffer | Uint8Array | string> =>
  body instanceof ReadableStream ? new Response(body).arrayBuffer() : body

/** R2: `ctx.files` on Workers. Streams are buffered before upload (R2 needs the length). */
export function r2(bindings: Bindings, name?: string): FileStore {
  const bucket = (): R2Binding => binding(bindings, name, 'files')
  return {
    async get(key) {
      const o = await bucket().get(key)
      if (!o) return null
      const type = o.httpMetadata?.contentType
      return {
        body: o.body,
        size: o.size,
        etag: o.httpEtag,
        ...(type ? { type } : {}),
        ...readers(o.body),
      }
    },
    async put(key, body, options) {
      await bucket().put(
        key,
        await bytes(body),
        options?.type ? { httpMetadata: { contentType: options.type } } : undefined,
      )
    },
    async delete(key) {
      await bucket().delete(key)
    },
    async list(prefix = '') {
      const keys: string[] = []
      let cursor: string | undefined
      do {
        const page = await bucket().list({ prefix, ...(cursor ? { cursor } : {}) })
        for (const o of page.objects) keys.push(o.key)
        cursor = page.truncated ? page.cursor : undefined
      } while (cursor)
      return keys.sort()
    },
  }
}

/** A key as a relative path: no `..`, no absolute paths, no backslashes or NUL. */
function safeKey(key: string): string {
  const parts = key.split('/')
  if (
    !key ||
    key.startsWith('/') ||
    /[\\\0]/.test(key) ||
    parts.some((p) => p === '' || p === '.' || p === '..' || p === META)
  )
    throw new Error(`ctx.files: invalid key ${JSON.stringify(key)}`)
  return key
}

/** Where the `fs` store keeps content types, beside the files. */
const META = '.fyrqo-meta'

interface Fs {
  readFile(path: string): Promise<Uint8Array<ArrayBuffer>>
  readFile(path: string, encoding: 'utf8'): Promise<string>
  writeFile(path: string, data: Uint8Array | string): Promise<void>
  rm(path: string, options: { force: boolean }): Promise<void>
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>
  stat(path: string): Promise<{ size: number; mtimeMs: number; isFile(): boolean }>
  readdir(path: string, options: { recursive: true }): Promise<string[]>
}

/** Files in a folder (`.data/files`), for Bun, Node and Deno servers. */
export function fsFiles(dir: string = DATA_FILES_DIR): FileStore {
  let fs: Promise<Fs> | undefined
  // Built at run time, like the SQLite modules: edge bundles never load it.
  const load = (): Promise<Fs> => {
    fs ??= import(['node', 'fs/promises'].join(':')) as Promise<Fs>
    return fs
  }
  const root = dir.replace(/\/+$/, '')
  const path = (key: string): string => `${root}/${safeKey(key)}`
  const meta = (key: string): string => `${root}/${META}/${safeKey(key)}.json`
  const parent = (p: string): string => p.slice(0, p.lastIndexOf('/'))
  return {
    async get(key) {
      const f = await load()
      const stat = await f.stat(path(key)).catch(() => null)
      if (!stat?.isFile()) return null
      const data = await f.readFile(path(key))
      const type = await f
        .readFile(meta(key), 'utf8')
        .then((t) => (JSON.parse(t) as { type?: string }).type)
        .catch(() => undefined)
      const body = new Response(data).body as ReadableStream<Uint8Array>
      return {
        body,
        ...readers(body),
        size: stat.size,
        etag: `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`,
        ...(type ? { type } : {}),
      }
    },
    async put(key, body, options) {
      const f = await load()
      const data =
        typeof body === 'string'
          ? body
          : new Uint8Array(
              body instanceof Uint8Array ? body : await new Response(body).arrayBuffer(),
            )
      await f.mkdir(parent(path(key)), { recursive: true })
      await f.writeFile(path(key), data)
      if (options?.type) {
        await f.mkdir(parent(meta(key)), { recursive: true })
        await f.writeFile(meta(key), JSON.stringify({ type: options.type }))
      } else await f.rm(meta(key), { force: true })
    },
    async delete(key) {
      const f = await load()
      await f.rm(path(key), { force: true })
      await f.rm(meta(key), { force: true })
    },
    async list(prefix = '') {
      const f = await load()
      const names = await f.readdir(root, { recursive: true }).catch(() => [] as string[])
      const keys: string[] = []
      for (const name of names) {
        const key = name.split('\\').join('/')
        if (key === META || key.startsWith(`${META}/`) || !key.startsWith(prefix)) continue
        if ((await f.stat(`${root}/${key}`)).isFile()) keys.push(key)
      }
      return keys.sort()
    },
  }
}

/** A cached response, as the server stores it (opaque here). */
export interface CachedPage {
  time: number
  [key: string]: unknown
}

/**
 * Cached responses in Workers KV, shared by every isolate and location (eventually consistent: a copy
 * may stay stale elsewhere for up to a minute). Implements the server's `CacheStore`, whose entries are `T`:
 * stored as JSON and read back as they were written.
 */
export function kvCache<T = CachedPage>(
  bindings: Bindings,
  name: string | undefined,
  options: { prefix: string },
): {
  get(key: string): Promise<T | undefined>
  set(key: string, entry: T, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
} {
  const kv = (): WorkersKvBinding => binding(bindings, name, 'cache.store')
  const { prefix } = options
  return {
    async get(key) {
      const text = await kv().get(prefix + key)
      return text === null ? undefined : (JSON.parse(text) as T)
    },
    async set(key, entry, options) {
      try {
        await kv().put(prefix + key, JSON.stringify(entry), kvTtl(options?.ttl))
      } catch (e) {
        // KV takes one write per second to a key. Refused for that, another isolate has just stored its copy.
        if (!/\b429\b/.test(String(e))) throw e
      }
    },
    async delete(key) {
      await kv().delete(prefix + key)
    },
    async keys() {
      const keys: string[] = []
      let cursor: string | undefined
      do {
        const page = await kv().list({ prefix, ...(cursor ? { cursor } : {}) })
        for (const k of page.keys) keys.push(k.name.slice(prefix.length))
        cursor = page.list_complete ? undefined : page.cursor
      } while (cursor)
      return keys
    },
  }
}

/** KV in memory, per process. */
export function memoryKv(): KvStore {
  const map = new Map<string, { text: string; expires: number | null }>()
  // Advance faster than insertions, including keys no client ever reads again. No global timer.
  let sweep = map.entries()
  function prune() {
    for (let n = 0; n < 2; n++) {
      const item = sweep.next()
      if (item.done) {
        sweep = map.entries()
        continue
      }
      const [key, entry] = item.value
      if (expired(entry.expires)) map.delete(key)
    }
  }
  return {
    async get(key) {
      const e = map.get(key)
      if (!e) return null
      if (expired(e.expires)) {
        map.delete(key)
        return null
      }
      return JSON.parse(e.text)
    },
    async set(key, value, options) {
      prune()
      map.set(key, { text: encode(value), expires: expiresAt(options?.ttl) })
    },
    async increment(key, { ttl }) {
      prune()
      const old = map.get(key)
      const count = (old && !expired(old.expires) ? Number(old.text) : 0) + 1
      if (!Number.isSafeInteger(count)) throw new TypeError('Expected an integer counter')
      map.set(key, { text: String(count), expires: expiresAt(ttl) })
      return count
    },
    async delete(key) {
      map.delete(key)
    },
  }
}
