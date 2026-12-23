/**
 * The app's own drivers (`drivers` in src/hooks.ts) and named stores: how `createData` picks them, makes a driver
 * function once with the host's bindings, and refuses what isn't a store. And the SQLite driver's transactions.
 */
import { expect, test } from 'bun:test'
import { createData, type Database, type Drivers, memoryKv, sqlite } from '../../src/data/index.ts'

test('a driver of the app takes the place of the option of the same name, with a warning', async () => {
  const warnings: string[] = []
  const kv = memoryKv()
  const data = createData(
    { kv: { driver: 'sqlite' }, db: { driver: 'sqlite' } },
    () => undefined,
    { kv },
    (m) => warnings.push(m),
  )
  expect(data.kv).toBe(kv)
  expect(data.db.dialect).toBe('sqlite')
  expect(warnings).toEqual([
    '[fyrqo] `data.kv` in fyrqo.config.ts is replaced by `drivers.kv` in src/hooks.ts',
  ])
})

test('a driver function is called once, on first use, with the bindings over the process env', async () => {
  let bindings: Record<string, unknown> | undefined
  const calls: Record<string, unknown>[] = []
  const db = sqlite()
  const data = createData({}, () => bindings, {
    db: ({ env }) => {
      calls.push(env)
      return db
    },
  })
  // Nothing made yet: on Workers the bindings come with the first request.
  expect(calls).toEqual([])
  bindings = { DATABASE_URL: 'from-binding', PATH: 'bound' }
  expect(data.db).toBe(db)
  expect(data.db).toBe(db)
  expect(calls.length).toBe(1)
  expect(calls[0]?.DATABASE_URL).toBe('from-binding')
  expect(calls[0]?.PATH).toBe('bound')
  // The process environment is there too.
  process.env.FYRQO_DRIVER_TEST = 'process'
  const again = createData({}, () => undefined, {
    db: ({ env }) => {
      calls.push(env)
      return db
    },
  })
  expect(again.db).toBe(db)
  expect(calls[1]?.FYRQO_DRIVER_TEST).toBe('process')
  delete process.env.FYRQO_DRIVER_TEST
})

test('named stores: from the options and from drivers, made on first use', async () => {
  const warnings: string[] = []
  const own = memoryKv()
  let made = 0
  const drivers: Drivers = {
    kvs: { own, cache: memoryKv() },
    dbs: {
      reports: () => {
        made++
        return sqlite()
      },
    },
  }
  const data = createData(
    {
      kvs: { cache: { driver: 'memory' }, sessions: { driver: 'sqlite' } },
      dbs: { analytics: { driver: 'sqlite' } },
    },
    () => undefined,
    drivers,
    (m) => warnings.push(m),
  )
  expect(Object.keys(data.kvs).sort()).toEqual(['cache', 'own', 'sessions'])
  expect(Object.keys(data.dbs).sort()).toEqual(['analytics', 'reports'])
  expect(data.kvs.own).toBe(own)
  expect(warnings).toEqual([
    '[fyrqo] `data.kvs.cache` in fyrqo.config.ts is replaced by `drivers.kvs.cache` in src/hooks.ts',
  ])
  await data.kvs.sessions?.set('a', 1)
  expect(await data.kvs.sessions?.get('a')).toBe(1)
  // Separate stores: the default KV doesn't see it.
  expect(await data.kv.get('a')).toBeNull()
  expect(made).toBe(0)
  await data.dbs.reports?.run('CREATE TABLE t (x)')
  expect(made).toBe(1)
  expect(data.dbs.analytics?.dialect).toBe('sqlite')
  expect(Object.isFrozen(data.kvs)).toBe(true)
})

test('an unknown driver name fails at start; a driver that is not a store fails on first use', () => {
  expect(() => createData({ dbs: { a: { driver: 'r2' } } })).toThrow(
    'data.dbs.a: unknown driver "r2"',
  )
  expect(() => createData({ kvs: { a: { driver: 'fs' } } })).toThrow(
    'data.kvs.a: unknown driver "fs"',
  )
  const notADb = { query: async () => [] }
  // @ts-expect-error: no `run`, so not a Database
  const data = createData({}, () => undefined, { db: notADb })
  expect(() => data.db).toThrow('drivers.db in src/hooks.ts is not a Database: it needs query, run')
})

test('ctx.db without a driver says where to set one', async () => {
  await expect(createData().db.query('SELECT 1')).rejects.toThrow(
    'ctx.db is not configured: set `data.db` in fyrqo.config.ts, or `drivers.db` in src/hooks.ts',
  )
})

const names = async (db: Database) =>
  (await db.query<{ name: string }>('SELECT name FROM t ORDER BY name')).map((r) => r.name)

test('sqlite: a nested transaction is a savepoint, undone alone', async () => {
  const db = sqlite()
  await db.run('CREATE TABLE t (name TEXT)')
  await db.transaction?.(async (tx) => {
    await tx.run('INSERT INTO t VALUES (?)', ['outer'])
    await expect(
      tx.transaction?.(async (inner) => {
        await inner.run('INSERT INTO t VALUES (?)', ['inner'])
        throw new Error('undo inner')
      }),
    ).rejects.toThrow('undo inner')
    await tx.transaction?.(async (inner) => {
      await inner.run('INSERT INTO t VALUES (?)', ['kept'])
    })
  })
  expect(await names(db)).toEqual(['kept', 'outer'])
})

test('sqlite: a failure after which SQLite has rolled back itself keeps its message', async () => {
  const db = sqlite()
  await db.run('CREATE TABLE t (name TEXT)')
  // As on a full disk.
  await db.query('PRAGMA max_page_count = 5')
  const sql = 'INSERT INTO t VALUES (zeroblob(100000))'
  const all = [
    () => db.run(sql),
    () => db.batch?.([{ sql }]),
    () => db.transaction?.((tx) => tx.run(sql)),
    () => db.transaction?.(async (tx) => tx.transaction?.((inner) => inner.run(sql))),
  ]
  for (const f of all) await expect(Promise.resolve(f())).rejects.toThrow('disk is full')
  await db.run('INSERT INTO t VALUES (?)', ['fits'])
  expect(await names(db)).toEqual(['fits'])
})

test('sqlite: a transaction handle used after its transaction ended throws', async () => {
  const db = sqlite()
  await db.run('CREATE TABLE t (name TEXT)')
  let leaked: Database | undefined
  await db.transaction?.(async (tx) => {
    leaked = tx
  })
  await expect(
    leaked?.run('INSERT INTO t VALUES (?)', ['late']) ?? Promise.resolve(),
  ).rejects.toThrow('this transaction has ended')
})

test('sqlite: transactions queue, and statements wait for the one holding the connection', async () => {
  const db = sqlite()
  await db.run('CREATE TABLE t (name TEXT)')
  const order: string[] = []
  const slow = (name: string) =>
    db.transaction?.(async (tx) => {
      order.push(`${name} start`)
      await tx.run('INSERT INTO t VALUES (?)', [name])
      await Bun.sleep(5)
      order.push(`${name} end`)
    })
  const read = db.query('SELECT name FROM t').then((rows) => order.push(`read ${rows.length}`))
  await Promise.all([slow('a'), slow('b'), read])
  // The read came first (nothing held the connection yet); the transactions never overlapped.
  expect(order).toEqual(['read 0', 'a start', 'a end', 'b start', 'b end'])
})
