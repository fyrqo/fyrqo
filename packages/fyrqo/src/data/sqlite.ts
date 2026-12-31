/**
 * The SQLite drivers: `ctx.db` on SQLite, and `ctx.kv` in a SQLite table. `bun:sqlite` on Bun, `node:sqlite` on
 * Node (22.13+) and Deno (2.2+). One connection per store, opened on first use. Stores may share a file: reads pass a
 * transaction that is open on another connection, and writes take turns (`turns.ts`).
 */

import {
  SQLITE_BUSY_PAUSE,
  SQLITE_BUSY_TIMEOUT,
  SQLITE_KV_SWEEP_WRITES,
  SQLITE_PATH,
} from '#config/defaults'
import { makeFolder } from './fs-files.ts'
import { keptInMemory, sqliteInMemory } from './in-memory.ts'
import { oneStatement } from './one-statement.ts'
import { enter, inLoop, isBusy, leave, patiently, pause } from './turns.ts'
import type { BatchResults, Database, KvStore, RunResult, SqlStatement } from './types.ts'
import { encode, expired, expiresAt } from './values.ts'

interface Prepared {
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
}
interface Connection {
  close(): void
  prepare(sql: string): Prepared
}
/** A connection and the file it is on, by its real path. A temporary database has none (`''`). */
interface Opened {
  c: Connection
  file: string
}

/** Values as SQLite takes them: `undefined` is `NULL`, booleans are 0 and 1, `-0` is 0 (as on the Rust runtime). */
export const bind = (params: readonly unknown[]): unknown[] =>
  params.map((p) => {
    if (p != null && typeof p === 'object' && !ArrayBuffer.isView(p) && !(p instanceof ArrayBuffer))
      throw new TypeError(
        'SQLite parameters must be scalar. Encode arrays and objects as JSON first.',
      )
    // Bun would keep its lowest 64 bits.
    if (typeof p === 'bigint' && BigInt.asIntN(64, p) !== p)
      throw new RangeError(`SQLite has 64 bits for a whole number: ${p} does not fit.`)
    return p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p === 0 ? 0 : p
  })

/** Node has SQLite from 22.5 on, and without a flag from 22.13 on. */
const missing = (cause: unknown): never => {
  throw new Error('SQLite needs Node 22.13 or later (or Bun, or Deno 2.2 or later).', { cause })
}

async function driver(path: string): Promise<Connection> {
  // Module names built at run time (bundlers fold plain constants): each runtime loads its own,
  // and edge bundles never see them.
  if (typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined') {
    const name = ['bun', 'sqlite'].join(':')
    const { Database } = (await import(name)) as { Database: new (path: string) => Connection }
    return new Database(path)
  }
  const name = ['node', 'sqlite'].join(':')
  const { DatabaseSync } = (await import(name).catch(missing)) as {
    DatabaseSync: new (path: string) => NodeConnection
  }
  const c = new DatabaseSync(path)
  return {
    close: () => c.close(),
    prepare: (sql) => {
      const statement = c.prepare(sql)
      statement.setReadBigInts(true)
      return {
        all: (...params) => statement.all(...params.map(whole)),
        run: (...params) => statement.run(...params.map(whole)),
      }
    },
  }
}

interface NodeConnection extends Connection {
  prepare(sql: string): Prepared & { setReadBigInts(enabled: boolean): void }
}

/**
 * `node:sqlite` stores every number as a decimal, so `4711` in a text column became "4711.0", and it refuses to read
 * a whole number that JavaScript would round. As BigInts, whole numbers go in and out as on Bun and in Rust.
 */
const whole = (p: unknown): unknown => (Number.isSafeInteger(p) ? BigInt(Number(p)) : p)

/** A statement of the app's. */
const prepare = (c: Connection, sql: string): Prepared => {
  oneStatement(sql)
  return c.prepare(sql)
}

/** Plain objects, column order kept (like the Rust driver). */
const rows = <T>(c: Connection, sql: string, params: readonly unknown[]): T[] =>
  prepare(c, sql)
    .all(...bind(params))
    .map((r) => {
      const row: Record<string, unknown> = { ...(r as object) }
      for (const name in row) if (typeof row[name] === 'bigint') row[name] = Number(row[name])
      return row
    }) as T[]

function exec(c: Connection, sql: string, params: readonly unknown[]): RunResult {
  const r = prepare(c, sql).run(...bind(params))
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
}

/** Undoes what is open. After some failures (a full disk) SQLite has done that itself: then nothing is left to undo. */
function undo(c: Connection, ...statements: string[]): void {
  try {
    for (const sql of statements) c.prepare(sql).run()
  } catch {
    // The failure that led here says more.
  }
}

/** Runs `body` inside a savepoint: kept when it returns, undone when it throws. Works in and out of a transaction. */
function savepoint<T>(c: Connection, name: string, body: () => T): T {
  c.prepare(`SAVEPOINT ${name}`).run()
  try {
    const out = body()
    c.prepare(`RELEASE ${name}`).run()
    return out
  } catch (e) {
    undo(c, `ROLLBACK TO ${name}`, `RELEASE ${name}`)
    throw e
  }
}

/**
 * A batch's statements in one savepoint: all or none. A statement runs once, for its rows. What it changed is asked of
 * SQLite after it: `changes()` keeps the number of an earlier write when a statement writes nothing.
 */
function batchOn<Rows extends readonly unknown[]>(
  c: Connection,
  statements: readonly SqlStatement[],
): BatchResults<Rows> {
  const counts = c.prepare(
    'SELECT total_changes() AS total, changes() AS last, last_insert_rowid() AS id',
  )
  const count = () => {
    const [found] = counts.all()
    const { total, last, id } = { total: 0, last: 0, id: 0, ...(found as object) }
    return { total: Number(total), last: Number(last), id: Number(id) }
  }
  let before = count().total
  const run = ({ sql, params = [] }: SqlStatement) => {
    const found = rows(c, sql, params)
    const { total, last, id } = count()
    const changes = total === before ? 0 : last
    before = total
    return { changes, lastInsertRowid: id, rows: found }
  }
  // One result for each statement, in their order: the types of the rows are the caller's word, as in `query<T>`.
  return savepoint(c, 'fyrqo_batch', () => statements.map(run)) as BatchResults<Rows>
}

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
    query: async (sql, params = []) => inLoop(rows(open(), sql, params)),
    run: async (sql, params = []) => inLoop(exec(open(), sql, params)),
    batch: async (statements) => inLoop(batchOn(open(), statements)),
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      const name = `fyrqo_tx${depth}`
      open().prepare(`SAVEPOINT ${name}`).run()
      let ended = false
      try {
        const out = await fn(transactionHandle(c, depth + 1, () => !ended && live()))
        open().prepare(`RELEASE ${name}`).run()
        return out
      } catch (e) {
        if (live()) undo(c, `ROLLBACK TO ${name}`, `RELEASE ${name}`)
        throw e
      } finally {
        ended = true
      }
    },
  }
}

/** How long a write waits for another writer, from `since` on: the milliseconds left. */
const waitFrom = (since: number): number => since + SQLITE_BUSY_TIMEOUT - performance.now()

/**
 * A new file gets WAL, so that reads and its one writer don't wait for each other. The mode stays in the file, so one
 * that exists keeps its own: other programs and a backup may count on it, and a file that can only be read has no other.
 */
async function connect(path: string): Promise<Opened> {
  const c = await driver(path).catch(async (e: unknown) => {
    // A `file:` address names its file in its own way.
    if (path.startsWith('file:')) throw e
    await makeFolder(path)
    return driver(path)
  })
  try {
    const [main] = rows<{ file: string | null }>(c, 'PRAGMA database_list', [])
    const file = main?.file ?? ''
    const start = performance.now()
    if (file) {
      const isNew = await patiently(
        () => waitFrom(start),
        () => {
          const [size] = rows<{ page_count: number }>(c, 'PRAGMA page_count', [])
          if (size?.page_count !== 0) return false
          c.prepare('PRAGMA journal_mode = WAL').all()
          return true
        },
      )
      // A server started in another folder than before begins with one.
      if (isNew) console.warn(`[fyrqo] new, empty database: ${file}`)
    }
    return { c, file }
  } catch (error) {
    c.close()
    throw error
  }
}

/** A store's connection, opened on first use, and how its statements and transactions take turns with other writers. */
function connection(path: string) {
  let conn: Promise<Opened> | undefined
  const open = (): Promise<Opened> => {
    conn ??= connect(path).catch((e: unknown) => {
      conn = undefined
      throw e
    })
    return conn
  }
  /** The statements and transactions of this store that wait or have the turn: a statement goes after them. */
  let queued = 0
  /** When a transaction of this store last ended. While one is open: never. */
  let ended = 0
  /**
   * Runs `work` when it is its turn. This store's own transactions take the time they need. When others need too
   * long, it runs without the turn: SQLite keeps writers apart itself, and its error says that the file is locked.
   */
  const inTurn = async <T>(
    { c, file }: Opened,
    as: 'short' | 'long',
    work: (left: () => number) => Promise<T>,
  ): Promise<T> => {
    const asked = performance.now()
    const left = (): number => Math.min(SQLITE_BUSY_TIMEOUT, waitFrom(Math.max(asked, ended)))
    const what = file || c
    queued++
    const mine = await enter(what, as, left)
    try {
      // A transaction of this store that waited too long can be open without the turn: the connection is its own.
      while (ended === Number.POSITIVE_INFINITY) await pause(SQLITE_BUSY_PAUSE)
      return await work(left)
    } finally {
      queued--
      if (mine) leave(what)
    }
  }
  return {
    /**
     * Runs `f` at once. It waits for its turn when something of this store does or another writer has the file, so
     * `f` must leave nothing behind when it fails. With `passes` it does not line up behind this store's own.
     */
    async statement<T>(f: (c: Connection) => T, passes = false): Promise<T> {
      const o = await open()
      if (passes || queued === 0)
        try {
          return inLoop(f(o.c))
        } catch (e) {
          if (!isBusy(e)) throw e
        }
      return inLoop(await inTurn(o, 'short', (left) => patiently(left, () => f(o.c))))
    },
    async transaction<T>(fn: (tx: Database) => Promise<T>): Promise<T> {
      const o = await open()
      return inTurn(o, 'long', async (left) => {
        await patiently(left, () => o.c.prepare('BEGIN IMMEDIATE').run())
        ended = Number.POSITIVE_INFINITY
        let live = true
        try {
          const out = await fn(transactionHandle(o.c, 1, () => live))
          live = false
          const done = performance.now()
          await patiently(
            () => waitFrom(done),
            () => o.c.prepare('COMMIT').run(),
          )
          return out
        } catch (e) {
          undo(o.c, 'ROLLBACK')
          throw e
        } finally {
          live = false
          ended = performance.now()
        }
      })
    },
  }
}

/**
 * A SQLite database (`:memory:` for a temporary one). Opened on first use. `transaction(fn)` holds the
 * connection: other statements on this database wait until it commits or rolls back, so none lands inside it.
 */
export function sqlite(path = SQLITE_PATH): Database {
  const { statement, transaction } = connection(path)
  return {
    dialect: 'sqlite',
    query: (sql, params = []) => statement((c) => rows(c, sql, params)),
    run: (sql, params = []) => statement((c) => exec(c, sql, params)),
    batch: (statements) => statement((c) => batchOn(c, statements)),
    transaction,
  }
}

/** KV in a SQLite table (`fyrqo_kv`), so values survive restarts. */
export function sqliteKv(path = SQLITE_PATH): KvStore {
  const { statement } = connection(path)
  let ready: Promise<unknown> | undefined
  // Needs no turn once the table is there.
  const init = (): Promise<unknown> => {
    ready ??= statement((c) => {
      exec(
        c,
        'CREATE TABLE IF NOT EXISTS fyrqo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL)',
        [],
      )
      exec(
        c,
        'CREATE INDEX IF NOT EXISTS fyrqo_kv_expiry ON fyrqo_kv(expires) WHERE expires IS NOT NULL',
        [],
      )
    }, true).catch((e: unknown) => {
      ready = undefined
      throw e
    })
    return ready
  }
  let writes = 0
  /** Runs the write `f`; now and then it removes expired keys first, also ones that nobody reads again. */
  const write = async <T>(f: (c: Connection) => T): Promise<T> => {
    await init()
    const sweep = ++writes % SQLITE_KV_SWEEP_WRITES === 0
    return statement((c) => {
      if (sweep)
        exec(
          c,
          'DELETE FROM fyrqo_kv WHERE rowid IN (SELECT rowid FROM fyrqo_kv WHERE expires <= ? ORDER BY expires LIMIT ?)',
          [Date.now(), 2 * SQLITE_KV_SWEEP_WRITES],
        )
      return f(c)
    })
  }
  const kv: KvStore = {
    /** Only reads, so it never waits for a writer: an expired row stays until a write removes it. */
    async get(key) {
      await init()
      const [row] = await statement(
        (c) =>
          rows<{ value: string; expires: number | null }>(
            c,
            'SELECT value, expires FROM fyrqo_kv WHERE key = ?',
            [key],
          ),
        true,
      )
      return row && !expired(row.expires) ? JSON.parse(row.value) : null
    },
    async increment(key, { ttl }) {
      const [r] = await write((c) =>
        rows<{ value: string }>(
          c,
          `INSERT INTO fyrqo_kv(key,value,expires) VALUES (?, '1', ?)
         ON CONFLICT(key) DO UPDATE SET value=CASE WHEN expires<=? THEN 1 ELSE CAST(value AS INTEGER)+1 END,
         expires=excluded.expires RETURNING value`,
          [key, expiresAt(ttl), Date.now()],
        ),
      )
      if (!r) throw new Error('Counter update returned no value')
      return Number(r.value)
    },
    async set(key, value, options) {
      const text = encode(key, value)
      await write((c) =>
        exec(c, 'INSERT OR REPLACE INTO fyrqo_kv (key, value, expires) VALUES (?, ?, ?)', [
          key,
          text,
          expiresAt(options?.ttl),
        ]),
      )
    },
    async delete(key) {
      await init()
      await statement((c) => exec(c, 'DELETE FROM fyrqo_kv WHERE key = ?', [key]))
    },
  }
  return sqliteInMemory(path) ? keptInMemory(kv) : kv
}
