/**
 * `ctx.kv`, `ctx.db` and `ctx.files`: storage that portable server code uses, with the same
 * behaviour on the TS and Rust runtimes. Drivers: `memory` (KV), `sqlite` (KV and database) and
 * `fs` (files) on Bun, Node (22.13+) and Deno (2.2+), via `bun:sqlite` or `node:sqlite`; on
 * Cloudflare Workers, `cloudflare-kv` (Workers KV), `d1` (D1) and `r2` (R2), through a binding.
 * `kvCache` keeps the response cache in Workers KV.
 */

import type { DataOptions, DriverOptions } from '#spec'
import { safeKey } from './fs-files.ts'
import { keptInMemory } from './in-memory.ts'
import { tooSoon } from './pace.ts'
import { bind } from './sqlite.ts'
import type {
  BatchResults,
  Database,
  FileStore,
  KvStore,
  RunResult,
  SqlStatement,
} from './types.ts'
import { type ClientKeys, Expiring, encode, readers } from './values.ts'

export {
  checksOnAccess,
  createData,
  createPubSub,
  createQueue,
  type Data,
  type DriverInput,
  type DriverSource,
  type Drivers,
  deferredDb,
  deferredKv,
} from './drivers.ts'
export { fsFiles, safeKey } from './fs-files.ts'
export { inMemory, sqliteInMemory } from './in-memory.ts'
export { paced, tooSoon } from './pace.ts'
export { memoryPubSub, type PubSub } from './pubsub.ts'
export { sqlite, sqliteKv } from './sqlite.ts'
export type {
  BatchResult,
  BatchResults,
  Database,
  FileStore,
  KvStore,
  RunResult,
  SqlStatement,
  StoredFile,
} from './types.ts'
export { type ClientKeys, Expiring } from './values.ts'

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
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<{ meta: D1Meta }>
}
interface D1Meta {
  changes?: number
  last_row_id?: number
}
interface D1Binding {
  prepare(sql: string): { bind(...values: unknown[]): D1Bound }
  batch(statements: D1Bound[]): Promise<{ meta: D1Meta; results?: unknown[] }[]>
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
      await kv().put(key, encode(key, value), kvTtl(options?.ttl))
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

/** D1: rows as objects; `run` gives `{ changes, lastInsertRowid }`; `batch` is D1's own (atomic), with the rows. */
export function d1(bindings: Bindings, name?: string): Database {
  const db = (): D1Binding => binding(bindings, name, 'db')
  const prepared = (sql: string, params: readonly unknown[] = []): D1Bound =>
    db()
      .prepare(sql)
      .bind(...bind(params))
  return {
    dialect: 'sqlite',
    async query<T>(sql: string, params: readonly unknown[] = []) {
      return (await prepared(sql, params).all<T>()).results
    },
    async run(sql, params = []) {
      return d1Result((await prepared(sql, params).run()).meta)
    },
    async batch<Rows extends readonly unknown[]>(statements: readonly SqlStatement[]) {
      const results = statements.length
        ? await db().batch(statements.map((s) => prepared(s.sql, s.params)))
        : []
      // One result for each statement, in their order: the types of the rows are the caller's word, as in `query<T>`.
      return results.map((r) => ({
        ...d1Result(r.meta),
        rows: r.results ?? [],
      })) as BatchResults<Rows>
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
      const o = await bucket().get(safeKey(key))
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
        safeKey(key),
        await bytes(body),
        options?.type ? { httpMetadata: { contentType: options.type } } : undefined,
      )
    },
    async delete(key) {
      await bucket().delete(safeKey(key))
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
        // Refused as too soon, another isolate has just stored its copy.
        if (!tooSoon(e)) throw e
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
export function memoryKv(clients?: ClientKeys): KvStore {
  const values = new Expiring<string>()
  const theirs = clients && new Expiring<string>(clients)
  const of = (key: string) => (theirs && key.startsWith(clients.prefix) ? theirs : values)
  const kv: KvStore = {
    async get(key) {
      const text = of(key).get(key)
      return text === undefined ? null : JSON.parse(text)
    },
    async set(key, value, options) {
      of(key).set(key, encode(key, value), options?.ttl)
    },
    async increment(key, { ttl }) {
      const count = Number(of(key).get(key) ?? 0) + 1
      if (!Number.isSafeInteger(count)) throw new TypeError('Expected an integer counter')
      of(key).set(key, String(count), ttl)
      return count
    },
    async delete(key) {
      of(key).delete(key)
    },
  }
  return keptInMemory(kv)
}
