/**
 * The conformance checks of `fyrqo/test/drivers`, run on every built-in driver: the Workers ones over stand-ins
 * of their bindings (D1's over SQLite itself). And a driver that breaks a rule fails the check for it.
 */
import { Database as BunSqlite } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type ConformanceCheck,
  databaseConformance,
  fileStoreConformance,
  kvConformance,
  pubsubConformance,
} from 'fyrqo/test/drivers'
import { memoryFiles } from '../../src/cli/testing/context.ts'
import {
  cloudflareKv,
  type Database,
  d1,
  fsFiles,
  type KvStore,
  memoryKv,
  memoryPubSub,
  type PubSub,
  r2,
  sqlite,
  sqliteKv,
} from '../../src/data/index.ts'
import { fakeKv, fakeR2 } from './fakes.ts'

/** A D1 binding over a SQLite database: `prepare().bind()`, `all`, `run`, and `batch` in one transaction. */
export function sqliteD1() {
  const db = new BunSqlite(':memory:')
  const prepare = (sql: string) => ({
    bind: (...values: unknown[]) => {
      const stmt = () => db.query(sql)
      return {
        all: async () => ({ results: stmt().all(...(values as never[])) }),
        first: async () => stmt().get(...(values as never[])),
        run: async () => {
          const r = stmt().run(...(values as never[]))
          return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }
        },
        // In a batch, D1 gives the rows of each statement beside its `meta`.
        runNow: () => {
          const before = db.query('SELECT total_changes() AS n').get() as { n: number }
          const results = stmt().all(...(values as never[]))
          const now = db
            .query('SELECT total_changes() AS n, last_insert_rowid() AS last_row_id')
            .get() as { n: number; last_row_id: number }
          return { results, meta: { changes: now.n - before.n, last_row_id: now.last_row_id } }
        },
      }
    },
  })
  return {
    prepare,
    async batch<Ran>(statements: { runNow(): Ran }[]) {
      return db.transaction(() => statements.map((s) => s.runNow()))()
    },
  }
}

const run = (checks: ConformanceCheck[]) => {
  for (const c of checks) test(c.name, c.run)
}

describe('memory kv', () => run(kvConformance(memoryKv)))
describe('sqlite kv', () => run(kvConformance(() => sqliteKv())))
describe('cloudflare-kv', () => {
  const KV = fakeKv()
  // Workers KV keeps a value at least 60 seconds: the expiry is not waited for.
  run(kvConformance(() => cloudflareKv(() => ({ KV }), 'KV'), { ttl: false }))
})

describe("the Cloudflare guide's kv over D1, as printed", () => {
  const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/cloudflare.md'), 'utf8')
  const code = guide.split('title="src/lib/d1-kv.ts"\n')[1]?.split('\n```')[0] ?? ''
  const file = join(mkdtempSync(join(tmpdir(), 'fyrqo-d1-kv-')), 'd1-kv.ts')
  writeFileSync(file, code)
  const make = async (): Promise<KvStore> => {
    const db = sqliteD1()
    await db
      .prepare(/CREATE TABLE.*/.exec(code)?.[0] ?? '')
      .bind()
      .run()
    return (await import(file)).d1Kv({ env: { DB: db } })
  }
  run(kvConformance(make, { ttl: 1 }))

  test('counts each of the requests that come at once, and anew after its time', async () => {
    const kv = await make()
    const counts = await Promise.all(
      Array.from({ length: 5 }, () => kv.increment?.('hits', { ttl: 60 })),
    )
    expect(counts).toEqual([1, 2, 3, 4, 5])
    await kv.set('old', 7, { ttl: -1 })
    expect([
      await kv.increment?.('old', { ttl: 60 }),
      await kv.increment?.('old', { ttl: 60 }),
    ]).toEqual([1, 2])
  })
})

describe('sqlite db', () => run(databaseConformance(() => sqlite())))
describe('sqlite db in a file', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'fyrqo-db-')), 'app.db')
  const db = sqlite(path)
  run(databaseConformance(() => db))
})
describe('d1', () => {
  const DB = sqliteD1()
  run(databaseConformance(() => d1(() => ({ DB }), 'DB')))
})

describe('fs files', () =>
  run(fileStoreConformance(() => fsFiles(mkdtempSync(join(tmpdir(), 'fyrqo-files-'))))))
describe('r2', () => {
  const FILES = fakeR2()
  run(fileStoreConformance(() => r2(() => ({ FILES }), 'FILES')))
})
describe('memoryFiles of fyrqo/test', () => run(fileStoreConformance(memoryFiles)))
describe('memory pubsub', () => {
  // One broker: each call is another client of it, as two instances would be.
  const broker = memoryPubSub()
  run(pubsubConformance(() => broker))
})

/** Runs the checks and gives the names of the ones that fail. */
async function failing(checks: ConformanceCheck[]): Promise<string[]> {
  const out: string[] = []
  for (const c of checks) await c.run().catch(() => out.push(c.name))
  return out
}

describe('a driver that breaks a rule fails its check', () => {
  test('a KV store that hands out the stored object, and never expires', async () => {
    const map = new Map<string, unknown>()
    const leaky: KvStore = {
      get: async <T>(k: string) => (map.get(k) ?? null) as T | null,
      set: async (k, v) => void map.set(k, v),
      delete: async (k) => void map.delete(k),
    }
    expect(await failing(kvConformance(() => leaky))).toEqual([
      'kv: a read is a copy',
      'kv: a value with a ttl expires',
      'kv: a value that is not JSON rejects',
    ])
  })

  test('a database whose transaction lets other statements in, and whose batch is not atomic', async () => {
    const inner = sqlite()
    const careless: Database = {
      query: inner.query,
      run: inner.run,
      async transaction(fn) {
        // One connection, no lock: what runs meanwhile lands in the transaction.
        const statements: [string, readonly unknown[] | undefined][] = []
        const tx: Database = {
          query: inner.query,
          run: async (sql, params) => {
            statements.push([sql, params])
            return inner.run(sql, params)
          },
        }
        await inner.run('SAVEPOINT careless')
        try {
          const out = await fn(tx)
          await inner.run('RELEASE careless')
          return out
        } catch (e) {
          await inner.run('ROLLBACK TO careless')
          await inner.run('RELEASE careless')
          throw e
        }
      },
      async batch(statements) {
        const out = []
        for (const s of statements) {
          const { batch } = inner
          out.push(...((await batch?.([s])) ?? []))
        }
        return out as never
      },
    }
    expect(await failing(databaseConformance(() => careless))).toEqual([
      'db: statements outside a transaction never land in it',
      'db: a batch with a failing statement changes nothing',
    ])
  })

  test('a broker that keeps each client to itself, trims text and never unsubscribes', async () => {
    const sloppy = (): PubSub => {
      // Each client hears only its own publishes: a broker that doesn't connect instances.
      const own = new Map<string, ((m: string) => void)[]>()
      return {
        publish: async (topic, message) => {
          for (const h of own.get(topic) ?? []) h(message.trim())
        },
        subscribe: (topic, handler) => {
          own.set(topic, [...(own.get(topic) ?? []), handler])
          return () => {}
        },
      }
    }
    expect(await failing(pubsubConformance(sloppy, { timeout: 50, settle: 10 }))).toEqual([
      "pubsub: a message reaches every subscriber of its topic, the publisher's own too",
      'pubsub: messages of one publisher arrive in the order sent',
      'pubsub: text arrives as it was sent',
      'pubsub: after unsubscribe nothing arrives',
    ])
  })
})

test('the Rust checks (fyrqo::data::conformance) are the TS checks of the same names, in the same order', async () => {
  const source = await Bun.file(
    join(import.meta.dir, '../../../../crates/fyrqo/src/data/conformance.rs'),
  ).text()
  const list = (name: string): string[] => {
    const body = source.split(`pub const ${name}: &[&str] = &[`)[1]?.split('];')[0] ?? ''
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? '')
  }
  const ts = (checks: ConformanceCheck[]) => checks.map((c) => c.name)
  const make = () => {
    throw new Error('not run')
  }
  expect(list('KV_CHECKS')).toEqual(ts(kvConformance(make)))
  expect(list('DATABASE_CHECKS')).toEqual(ts(databaseConformance(make)))
  expect(list('PUBSUB_CHECKS')).toEqual(ts(pubsubConformance(make)))
  // Rust file bodies are text: its file checks are the TS ones that don't need streams, types and etags.
  const rustFiles = list('FILE_CHECKS')
  expect(rustFiles.length).toBeGreaterThan(0)
  expect(ts(fileStoreConformance(make)).filter((n) => rustFiles.includes(n))).toEqual(rustFiles)
})
