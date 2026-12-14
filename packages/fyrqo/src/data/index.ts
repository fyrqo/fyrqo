/**
 * `ctx.kv`, `ctx.db` and `ctx.files`: storage that portable server code uses, with the same
 * behaviour on the TS and Rust runtimes. Drivers: `memory` (KV), `sqlite` (KV and database) and
 * `fs` (files) on Bun, Node (22.5+) and Deno (2.2+), via `bun:sqlite` or `node:sqlite`; on
 * Cloudflare Workers, `cloudflare-kv` (Workers KV), `d1` (D1) and `r2` (R2), through a binding.
 * `kvCache` keeps the response cache in Workers KV.
 */

import { DATA_FILES_DIR, KV_DRIVER, SQLITE_PATH } from '#config/defaults'
import type { DataOptions, DriverOptions } from '#spec'

/** JSON values, with an optional time to live in seconds. */
export interface KvStore {
  get<T = unknown>(key: string): Promise<T | null>
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
}

export interface RunResult {
  changes: number
  lastInsertRowid: number
}

/** SQL with `?` placeholders; rows come back as objects. */
export interface Database {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  run(sql: string, params?: unknown[]): Promise<RunResult>
}

/** A stored file: its bytes as a stream, and what is known about it. */
export interface StoredFile {
  body: ReadableStream<Uint8Array>
  size: number
  /** The content type it was stored with. */
  type?: string
  /** Changes whenever the file does (for `ETag`). */
  etag: string
  /** The body as text (once: it reads `body`). Portable to the Rust runtime. */
  text(): Promise<string>
  /** The body parsed as JSON (once). Portable to the Rust runtime. */
  json<T = unknown>(): Promise<T>
}

/** `text()` and `json()` over a file's body stream. */
function readers(body: ReadableStream<Uint8Array>): Pick<StoredFile, 'text' | 'json'> {
  return {
    text: () => new Response(body).text(),
    json: <T>() => new Response(body).json() as Promise<T>,
  }
}

/** Files by key (`avatars/ann.png`): R2 on Workers, a folder on servers. */
export interface FileStore {
  get(key: string): Promise<StoredFile | null>
  put(
    key: string,
    body: ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array | string,
    options?: { type?: string },
  ): Promise<void>
  delete(key: string): Promise<void>
  /** Keys starting with `prefix`, sorted. */
  list(prefix?: string): Promise<string[]>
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
interface D1Binding {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all(): Promise<{ results: unknown[] }>
      run(): Promise<{ meta: { changes?: number; last_row_id?: number } }>
    }
  }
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

/** D1: rows as objects; `run` gives `{ changes, lastInsertRowid }`. */
export function d1(bindings: Bindings, name?: string): Database {
  const db = (): D1Binding => binding(bindings, name, 'db')
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (
        await db()
          .prepare(sql)
          .bind(...bind(params))
          .all()
      ).results as T[]
    },
    async run(sql, params = []) {
      const { meta } = await db()
        .prepare(sql)
        .bind(...bind(params))
        .run()
      return { changes: meta.changes ?? 0, lastInsertRowid: meta.last_row_id ?? 0 }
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
      await kv().put(prefix + key, JSON.stringify(entry), kvTtl(options?.ttl))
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

const encode = (value: unknown): string => {
  const text = JSON.stringify(value)
  if (text === undefined) throw new Error('ctx.kv: the value is not JSON-serializable')
  return text
}

const expiresAt = (ttl: number | undefined): number | null =>
  ttl !== undefined && Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl * 1000 : null

const expired = (expires: number | null): boolean => expires !== null && expires <= Date.now()

/** KV in memory, per process. */
export function memoryKv(): KvStore {
  const map = new Map<string, { text: string; expires: number | null }>()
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
      map.set(key, { text: encode(value), expires: expiresAt(options?.ttl) })
    },
    async delete(key) {
      map.delete(key)
    },
  }
}

interface Statement {
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
}
interface Connection {
  prepare(sql: string): Statement
}

const bind = (params: unknown[]): unknown[] =>
  params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p))

async function connect(path: string): Promise<Connection> {
  // Module names built at run time (bundlers fold plain constants): each runtime loads its own,
  // and edge bundles never see them.
  if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined') {
    const name = ['bun', 'sqlite'].join(':')
    const { Database } = (await import(name)) as { Database: new (path: string) => Connection }
    return new Database(path)
  }
  const name = ['node', 'sqlite'].join(':')
  const { DatabaseSync } = (await import(name)) as {
    DatabaseSync: new (path: string) => Connection
  }
  return new DatabaseSync(path)
}

/** A SQLite database (`:memory:` for a temporary one). Opened on first use. */
export function sqlite(path = SQLITE_PATH): Database {
  let conn: Promise<Connection> | undefined
  const db = (): Promise<Connection> => {
    conn ??= connect(path)
    return conn
  }
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      // Plain objects, column order kept (like the Rust driver).
      return (await db())
        .prepare(sql)
        .all(...bind(params))
        .map((r) => ({ ...(r as object) })) as T[]
    },
    async run(sql, params = []) {
      const r = (await db()).prepare(sql).run(...bind(params))
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
    },
  }
}

/** KV in a SQLite table (`fyrqo_kv`), so values survive restarts. */
export function sqliteKv(path = SQLITE_PATH): KvStore {
  const db = sqlite(path)
  let ready: Promise<unknown> | undefined
  const init = (): Promise<unknown> => {
    ready ??= db.run(
      'CREATE TABLE IF NOT EXISTS fyrqo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL)',
    )
    return ready
  }
  const kv: KvStore = {
    async get(key) {
      await init()
      const [row] = await db.query<{ value: string; expires: number | null }>(
        'SELECT value, expires FROM fyrqo_kv WHERE key = ?',
        [key],
      )
      if (!row) return null
      if (expired(row.expires)) {
        // Only the row that was read: a refresh written since then keeps its new value.
        await db.run('DELETE FROM fyrqo_kv WHERE key = ? AND expires = ?', [key, row.expires])
        return null
      }
      return JSON.parse(row.value)
    },
    async set(key, value, options) {
      await init()
      await db.run('INSERT OR REPLACE INTO fyrqo_kv (key, value, expires) VALUES (?, ?, ?)', [
        key,
        encode(value),
        expiresAt(options?.ttl),
      ])
    },
    async delete(key) {
      await init()
      await db.run('DELETE FROM fyrqo_kv WHERE key = ?', [key])
    },
  }
  return kv
}

const noFiles = (): Promise<never> =>
  Promise.reject(new Error('ctx.files is not configured: set `data.files` in fyrqo.config.ts'))
const unconfiguredFiles: FileStore = { get: noFiles, put: noFiles, delete: noFiles, list: noFiles }

const unconfigured: Database = {
  query: () =>
    Promise.reject(new Error('ctx.db is not configured: set `data.db` in fyrqo.config.ts')),
  run: () =>
    Promise.reject(new Error('ctx.db is not configured: set `data.db` in fyrqo.config.ts')),
}

/**
 * The stores `data` options describe (the Rust runtime reads the same options). `bindings`
 * gives the platform's `env` for the Workers drivers.
 */
export function createData(
  options: DataOptions = {},
  bindings: Bindings = () => undefined,
): { kv: KvStore; db: Database; files: FileStore } {
  const kvDriver = options.kv?.driver ?? KV_DRIVER
  if (kvDriver !== 'memory' && kvDriver !== 'sqlite' && kvDriver !== 'cloudflare-kv')
    throw new Error(`data.kv: unknown driver "${kvDriver}"`)
  const dbDriver = options.db?.driver
  if (dbDriver !== undefined && dbDriver !== 'sqlite' && dbDriver !== 'd1')
    throw new Error(`data.db: unknown driver "${dbDriver}"`)
  const filesDriver = options.files?.driver
  if (filesDriver !== undefined && filesDriver !== 'r2' && filesDriver !== 'fs')
    throw new Error(`data.files: unknown driver "${filesDriver}"`)
  return {
    kv:
      kvDriver === 'sqlite'
        ? sqliteKv(options.kv?.path)
        : kvDriver === 'cloudflare-kv'
          ? cloudflareKv(bindings, options.kv?.binding)
          : memoryKv(),
    db:
      dbDriver === 'sqlite'
        ? sqlite(options.db?.path)
        : dbDriver === 'd1'
          ? d1(bindings, options.db?.binding)
          : unconfigured,
    files:
      filesDriver === 'r2'
        ? r2(bindings, options.files?.binding)
        : filesDriver === 'fs'
          ? fsFiles(options.files?.path)
          : unconfiguredFiles,
  }
}
