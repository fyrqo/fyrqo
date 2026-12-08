import { expect, test } from 'bun:test'
import { createData, memoryKv, sqlite, sqliteKv } from '../src/index.ts'

for (const [name, make] of [
  ['memory', memoryKv],
  ['sqlite', () => sqliteKv()],
] as const) {
  test(`${name} kv: get, set, delete, ttl`, async () => {
    const kv = make()
    expect(await kv.get('a')).toBeNull()
    await kv.set('a', { n: 1, list: [1, 'x'] })
    const v = await kv.get<{ n: number; list: unknown[] }>('a')
    expect(v).toEqual({ n: 1, list: [1, 'x'] })
    // Reads are copies.
    ;(v as { n: number }).n = 2
    expect(await kv.get('a')).toEqual({ n: 1, list: [1, 'x'] })
    await kv.set('short', 1, { ttl: 0.01 })
    await Bun.sleep(20)
    expect(await kv.get('short')).toBeNull()
    await kv.delete('a')
    expect(await kv.get('a')).toBeNull()
    expect(kv.set('f', () => 1)).rejects.toThrow('not JSON-serializable')
  })
}

test('sqlite database: run and query', async () => {
  const db = sqlite()
  await db.run('CREATE TABLE posts (id INTEGER PRIMARY KEY, title TEXT, score REAL, draft INTEGER)')
  const r = await db.run('INSERT INTO posts (title, score, draft) VALUES (?, ?, ?)', [
    'Hi',
    1.5,
    true,
  ])
  expect(r).toEqual({ changes: 1, lastInsertRowid: 1 })
  await db.run('INSERT INTO posts (title, score, draft) VALUES (?, ?, ?)', ['Yo', null, false])
  expect(await db.query('SELECT title, id, score, draft FROM posts ORDER BY id')).toEqual([
    { title: 'Hi', id: 1, score: 1.5, draft: 1 },
    { title: 'Yo', id: 2, score: null, draft: 0 },
  ])
})

test('createData: defaults and errors', async () => {
  const d = createData()
  await d.kv.set('x', 1)
  expect(await d.kv.get('x')).toBe(1)
  expect(d.db.query('SELECT 1')).rejects.toThrow('not configured')
  expect(() => createData({ db: { driver: 'postgres' as 'sqlite' } })).toThrow('unknown driver')
})

test('Workers KV and D1 drivers resolve their bindings when used', async () => {
  const { createData } = await import('../src/index.ts')
  const store = new Map<string, { value: string; ttl?: number }>()
  const KV = {
    get: async (k: string) => store.get(k)?.value ?? null,
    put: async (k: string, value: string, o?: { expirationTtl?: number }) => {
      store.set(k, { value, ...(o?.expirationTtl ? { ttl: o.expirationTtl } : {}) })
    },
    delete: async (k: string) => {
      store.delete(k)
    },
  }
  const calls: unknown[][] = []
  const DB = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => {
        calls.push([sql, ...values])
        return {
          all: async () => ({ results: [{ id: 1 }] }),
          run: async () => ({ meta: { changes: 1, last_row_id: 7 } }),
        }
      },
    }),
  }
  let env: Record<string, unknown> | undefined
  const { kv, db } = createData(
    { kv: { driver: 'cloudflare-kv', binding: 'KV' }, db: { driver: 'd1', binding: 'DB' } },
    () => env,
  )
  await expect(kv.get('x')).rejects.toThrow('no binding named "KV"')
  env = { KV, DB }
  await kv.set('x', { a: 1 }, { ttl: 5 })
  expect(store.get('x')).toEqual({ value: '{"a":1}', ttl: 60 })
  expect(await kv.get('x')).toEqual({ a: 1 })
  await kv.delete('x')
  expect(await kv.get('x')).toBeNull()
  expect(await db.query('SELECT ?', [true])).toEqual([{ id: 1 }])
  expect(await db.run('INSERT', [undefined])).toEqual({ changes: 1, lastInsertRowid: 7 })
  expect(calls).toEqual([
    ['SELECT ?', 1],
    ['INSERT', null],
  ])
})
