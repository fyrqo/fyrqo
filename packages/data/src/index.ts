/**
 * `ctx.kv` and `ctx.db`: storage that portable server code uses, with the same behaviour on
 * the TS and Rust runtimes. Drivers: `memory` (KV) and `sqlite` (KV and database) on Bun,
 * Node (22.5+) and Deno (2.2+), via `bun:sqlite` or `node:sqlite`; on Cloudflare Workers,
 * `cloudflare-kv` (Workers KV) and `d1` (D1), through a binding.
 */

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

import type { DataOptions, DriverOptions } from '@fyrqo/spec'

export type { DataOptions, DriverOptions }

/** The platform's bindings (Workers `env`), looked up when a store is used. */
export type Bindings = () => Record<string, unknown> | undefined

interface WorkersKvBinding {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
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
      const ttl = options?.ttl
      await kv().put(
        key,
        encode(value),
        ttl !== undefined && Number.isFinite(ttl) && ttl > 0
          ? { expirationTtl: Math.max(60, Math.ceil(ttl)) }
          : undefined,
      )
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
export function sqlite(path = ':memory:'): Database {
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
export function sqliteKv(path = ':memory:'): KvStore {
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
        await kv.delete(key)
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
): { kv: KvStore; db: Database } {
  const kvDriver = options.kv?.driver ?? 'memory'
  if (kvDriver !== 'memory' && kvDriver !== 'sqlite' && kvDriver !== 'cloudflare-kv')
    throw new Error(`data.kv: unknown driver "${kvDriver}"`)
  const dbDriver = options.db?.driver
  if (dbDriver !== undefined && dbDriver !== 'sqlite' && dbDriver !== 'd1')
    throw new Error(`data.db: unknown driver "${dbDriver}"`)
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
  }
}
