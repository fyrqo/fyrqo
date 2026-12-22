/**
 * The SQLite drivers: `ctx.db` on SQLite, and `ctx.kv` in a SQLite table. `bun:sqlite` on Bun, `node:sqlite` on
 * Node (22.5+) and Deno (2.2+). One connection per store, opened on first use.
 */

import { SQLITE_BUSY_TIMEOUT, SQLITE_KV_SWEEP_WRITES, SQLITE_PATH } from '#config/defaults'
import type { Database, KvStore, RunResult, SqlStatement } from './types.ts'
import { encode, expired, expiresAt } from './values.ts'

interface Prepared {
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
}
interface Connection {
  close(): void
  prepare(sql: string): Prepared
}

/** Values as SQLite takes them: `undefined` is `NULL`, booleans are 0 and 1 (as on the Rust runtime). */
export const bind = (params: readonly unknown[]): unknown[] =>
  params.map((p) => {
    if (p != null && typeof p === 'object' && !ArrayBuffer.isView(p) && !(p instanceof ArrayBuffer))
      throw new TypeError(
        'SQLite parameters must be scalar. Encode arrays and objects as JSON first.',
      )
    return p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p
  })

async function driver(path: string): Promise<Connection> {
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

async function connect(path: string): Promise<Connection> {
  const c = await driver(path)
  if (path && path !== SQLITE_PATH) {
    try {
      c.prepare(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT}`).all()
      c.prepare('PRAGMA journal_mode = WAL').all()
    } catch (error) {
      c.close()
      throw error
    }
  }
  return c
}

/** Plain objects, column order kept (like the Rust driver). */
const rows = <T>(c: Connection, sql: string, params: readonly unknown[]): T[] =>
  c
    .prepare(sql)
    .all(...bind(params))
    .map((r) => ({ ...(r as object) })) as T[]

function exec(c: Connection, sql: string, params: readonly unknown[]): RunResult {
  const r = c.prepare(sql).run(...bind(params))
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
}

/** Runs `body` inside a savepoint: kept when it returns, undone when it throws. Works in and out of a transaction. */
function savepoint<T>(c: Connection, name: string, body: () => T): T {
  c.prepare(`SAVEPOINT ${name}`).run()
  try {
    const out = body()
    c.prepare(`RELEASE ${name}`).run()
    return out
  } catch (e) {
    c.prepare(`ROLLBACK TO ${name}`).run()
    c.prepare(`RELEASE ${name}`).run()
    throw e
  }
}

const batchOn = (c: Connection, statements: readonly SqlStatement[]): RunResult[] =>
  savepoint(c, 'fyrqo_batch', () => statements.map((s) => exec(c, s.sql, s.params ?? [])))

/**
 * A transaction's handle: its statements run on the held connection, and a nested `transaction` is a savepoint.
 * Used after its transaction ended, it throws: the statement would run outside it.
 */
function transactionHandle(c: Connection, depth: number, live: () => boolean): Database {
  const open = (): Connection => {
    if (!live()) throw new Error('ctx.db: this transaction has ended; use ctx.db')
    return c
  }
  return {
    dialect: 'sqlite',
    query: async (sql, params = []) => rows(open(), sql, params),
    run: async (sql, params = []) => exec(open(), sql, params),
    batch: async (statements) => batchOn(open(), statements),
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      const name = `fyrqo_tx${depth}`
      open().prepare(`SAVEPOINT ${name}`).run()
      let ended = false
      try {
        const out = await fn(transactionHandle(c, depth + 1, () => !ended && live()))
        open().prepare(`RELEASE ${name}`).run()
        return out
      } catch (e) {
        open().prepare(`ROLLBACK TO ${name}`).run()
        open().prepare(`RELEASE ${name}`).run()
        throw e
      } finally {
        ended = true
      }
    },
  }
}

/**
 * A SQLite database (`:memory:` for a temporary one). Opened on first use. `transaction(fn)` holds the
 * connection: other statements on this database wait until it commits or rolls back, so none lands inside it.
 */
export function sqlite(path = SQLITE_PATH): Database {
  let conn: Promise<Connection> | undefined
  const open = (): Promise<Connection> => {
    conn ??= connect(path).catch((e: unknown) => {
      conn = undefined
      throw e
    })
    return conn
  }
  // The transaction holding the connection, if any, and the queue of the ones waiting for it.
  let held = false
  let tail: Promise<void> = Promise.resolve()
  /** Runs `f` once no transaction holds the connection, in the same turn as the check. */
  const free = async <T>(f: (c: Connection) => T): Promise<T> => {
    const c = await open()
    while (held) await tail
    return f(c)
  }
  /** Waits for the transactions queued before, then holds the connection until the returned release. */
  const acquire = async (): Promise<() => void> => {
    const before = tail
    let release = (): void => {}
    tail = before.then(() => new Promise<void>((r) => (release = r)))
    await before
    held = true
    return () => {
      held = false
      release()
    }
  }
  return {
    dialect: 'sqlite',
    query: (sql, params = []) => free((c) => rows(c, sql, params)),
    run: (sql, params = []) => free((c) => exec(c, sql, params)),
    batch: (statements) => free((c) => batchOn(c, statements)),
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      const c = await open()
      const release = await acquire()
      let ended = false
      try {
        c.prepare('BEGIN IMMEDIATE').run()
        try {
          const out = await fn(transactionHandle(c, 1, () => !ended))
          c.prepare('COMMIT').run()
          return out
        } catch (e) {
          rollback(c)
          throw e
        }
      } finally {
        ended = true
        release()
      }
    },
  }
}

/** Undoes the open transaction; SQLite has already ended some failed ones itself. */
function rollback(c: Connection): void {
  try {
    c.prepare('ROLLBACK').run()
  } catch {
    // No transaction left to undo.
  }
}

/** KV in a SQLite table (`fyrqo_kv`), so values survive restarts. */
export function sqliteKv(path = SQLITE_PATH): KvStore {
  const db = sqlite(path)
  let ready: Promise<unknown> | undefined
  const init = (): Promise<unknown> => {
    ready ??= db
      .run(
        'CREATE TABLE IF NOT EXISTS fyrqo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL)',
      )
      .then(() =>
        db.run(
          'CREATE INDEX IF NOT EXISTS fyrqo_kv_expiry ON fyrqo_kv(expires) WHERE expires IS NOT NULL',
        ),
      )
      .catch((e: unknown) => {
        ready = undefined
        throw e
      })
    return ready
  }
  let writes = 0
  async function prepareWrite() {
    await init()
    if (++writes % SQLITE_KV_SWEEP_WRITES === 0)
      await db.run(
        'DELETE FROM fyrqo_kv WHERE rowid IN (SELECT rowid FROM fyrqo_kv WHERE expires <= ? ORDER BY expires LIMIT ?)',
        [Date.now(), 2 * SQLITE_KV_SWEEP_WRITES],
      )
  }
  return {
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
    async increment(key, { ttl }) {
      await prepareWrite()
      const [r] = await db.query<{ value: string }>(
        `INSERT INTO fyrqo_kv(key,value,expires) VALUES (?, '1', ?)
         ON CONFLICT(key) DO UPDATE SET value=CASE WHEN expires<=? THEN 1 ELSE CAST(value AS INTEGER)+1 END,
         expires=excluded.expires RETURNING value`,
        [key, expiresAt(ttl), Date.now()],
      )
      if (!r) throw new Error('Counter update returned no value')
      return Number(r.value)
    },
    async set(key, value, options) {
      await prepareWrite()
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
}
