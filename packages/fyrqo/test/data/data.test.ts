import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createData, fsFiles, kvCache, memoryKv, sqlite, sqliteKv } from '../../src/data/index.ts'
import { fakeKv, fakeR2 } from './fakes.ts'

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

test('reading an expired sqlite key never erases a refresh written meanwhile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-kv-'))
  const file = join(dir, 'kv.db')
  const disk = sqlite(file)
  expect(await disk.query('PRAGMA journal_mode')).toMatchObject([{ journal_mode: 'wal' }])
  // A wait inside SQLite would stop the whole process (sqlite-file.test.ts).
  expect(await disk.query('PRAGMA busy_timeout')).toMatchObject([{ timeout: 0 }])
  const reader = sqliteKv(file)
  const writer = sqliteKv(file)
  for (let i = 0; i < 10; i++) {
    const key = `k${i}`
    await writer.set(key, 'old', { ttl: 0.001 })
    await Bun.sleep(5)
    // The read sees the expired row; the refresh lands before or after its cleanup.
    await Promise.all([reader.get(key), writer.set(key, 'fresh')])
    expect(await reader.get(key)).toBe('fresh')
  }
})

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
  const { createData } = await import('../../src/data/index.ts')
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

const stream = (text: string): ReadableStream<Uint8Array> =>
  new Response(text).body as ReadableStream<Uint8Array>

for (const [name, make] of [
  [
    'r2',
    () => {
      const FILES = fakeR2()
      return createData({ files: { driver: 'r2', binding: 'FILES' } }, () => ({ FILES })).files
    },
  ],
  ['fs', () => fsFiles(mkdtempSync(join(tmpdir(), 'fyrqo-files-')))],
] as const) {
  test(`${name} files: put (string, bytes, stream), get, list by prefix, delete`, async () => {
    const files = make()
    expect(await files.get('a.txt')).toBeNull()
    await files.put('a.txt', 'hello', { type: 'text/plain' })
    await files.put('img/1.bin', new Uint8Array([1, 2, 3]))
    await files.put('img/2.bin', stream('streamed'))
    await files.put('img/3.bin', new TextEncoder().encode('x').buffer as ArrayBuffer)
    const a = await files.get('a.txt')
    expect(a?.size).toBe(5)
    expect(a?.type).toBe('text/plain')
    expect(typeof a?.etag).toBe('string')
    expect(await new Response(a?.body).text()).toBe('hello')
    expect(await new Response((await files.get('img/2.bin'))?.body).text()).toBe('streamed')
    // text() / json(): the portable reads (the Rust runtime has them too).
    expect(await (await files.get('img/2.bin'))?.text()).toBe('streamed')
    await files.put('doc.json', '{"n":1}')
    expect(await (await files.get('doc.json'))?.json()).toEqual({ n: 1 })
    await files.delete('doc.json')
    expect((await files.get('img/1.bin'))?.type).toBeUndefined()
    // Paged listing is followed to the end.
    expect(await files.list('img/')).toEqual(['img/1.bin', 'img/2.bin', 'img/3.bin'])
    expect(await files.list()).toEqual(['a.txt', 'img/1.bin', 'img/2.bin', 'img/3.bin'])
    await files.delete('img/1.bin')
    expect(await files.get('img/1.bin')).toBeNull()
    expect(await files.list('img/')).toEqual(['img/2.bin', 'img/3.bin'])
  })
}

test('fs files: keys stay inside the folder', async () => {
  const files = fsFiles(mkdtempSync(join(tmpdir(), 'fyrqo-files-')))
  for (const key of ['../x', '/etc/passwd', 'a/../b', 'a\\b', '', 'a//b', '.fyrqo-meta/x'])
    await expect(files.put(key, 'x')).rejects.toThrow('ctx.files: invalid key')
})

test('ctx.files is off unless configured; unknown drivers are refused', async () => {
  await expect(createData().files.get('x')).rejects.toThrow('ctx.files is not configured')
  expect(() => createData({ files: { driver: 'sqlite' } })).toThrow('data.files: unknown driver')
})

test('kvCache: prefixed entries, the KV TTL floor, keys() across pages', async () => {
  const ISR = fakeKv()
  const cache = kvCache(() => ({ ISR }), 'ISR', { prefix: 'isr:' })
  const entry = { body: '<p>', status: 200, headers: [], time: 1 }
  await cache.set('a.test/blog', entry, { ttl: 10 })
  await cache.set('a.test/blog?page=2', entry, { ttl: 3600.5 })
  await cache.set('a.test/about', entry)
  await ISR.put('other', '1')
  expect(ISR.ttls).toEqual({
    'isr:a.test/blog': 60,
    'isr:a.test/blog?page=2': 3601,
    'isr:a.test/about': undefined,
    other: undefined,
  })
  expect(await cache.get('a.test/blog')).toEqual(entry)
  expect(await cache.get('a.test/nope')).toBeUndefined()
  expect((await cache.keys()).sort()).toEqual(['a.test/about', 'a.test/blog', 'a.test/blog?page=2'])
  await cache.delete('a.test/about')
  expect(ISR.map.has('isr:a.test/about')).toBe(false)
})

test('SQLite rejects nested bind parameters instead of silently storing a coerced value', async () => {
  const db = sqlite()
  for (const value of [[1, 2], { x: 1 }])
    await expect(db.run('SELECT ?', [value])).rejects.toThrow('scalar')
  expect(await db.query('SELECT hex(?) AS data', [new Uint8Array([1, 2])])).toEqual([
    { data: '0102' },
  ])
})

test('ongoing sqlite writes sweep expired keys that no one reads again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-sweep-'))
  const file = join(dir, 'cleanup.db')
  const kv = sqliteKv(file)
  await kv.set('old', 0, { ttl: 0.001 })
  await Bun.sleep(4)
  await kv.set('permanent', true)
  for (let n = 0; n < 100; n++) await kv.increment?.('count', { ttl: 60 })
  expect(await sqlite(file).query('SELECT key FROM fyrqo_kv ORDER BY key')).toEqual([
    { key: 'count' },
    { key: 'permanent' },
  ])
})
