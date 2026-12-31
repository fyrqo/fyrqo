/**
 * The conformance checks of `fyrqo/test/drivers` (RFC 0023): what every `KvStore`, `Database`, `FileStore` and
 * `PubSub` must do, so a driver of your own behaves as the built-in ones do. The built-in drivers pass them, and the Rust
 * runtime's (`fyrqo::data::conformance`) run checks of the same names.
 *
 * Each check is `{ name, run }` for any test runner. It uses keys and tables of its own (`fyrqo-conformance-…`),
 * removes what it wrote, and throws an `Error` that says what differed.
 */

import type { PubSub } from './pubsub.ts'
import type { Database, FileStore, KvStore, RunResult } from './types.ts'

/** One check: give it to your test runner (`for (const c of kvConformance(make)) test(c.name, c.run)`). */
export interface ConformanceCheck {
  name: string
  run: () => Promise<void>
}

/** Makes the store a check runs on: a new one each time, or the same. */
export type Make<T> = () => T | Promise<T>

export interface KvConformanceOptions {
  /**
   * The `ttl` (seconds) the expiry check sets, then waits out; `false` skips the wait (a store whose shortest
   * TTL is long, like Workers KV's 60 seconds). Default 0.05.
   */
  ttl?: number | false
}

const fail = (what: string, message: string): never => {
  throw new Error(`${what}: ${message}`)
}

/** Equal as JSON, key order included (rows keep the query's column order). */
function same(what: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) fail(what, `expected ${e}, got ${a}`)
}

/** Resolves when the promise rejects; fails when it resolves. */
async function rejects(what: string, run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (e) {
    return e
  }
  return fail(what, 'expected it to reject, and it resolved')
}

const unique = (): string => `fyrqo-conformance-${crypto.randomUUID().slice(0, 8)}`
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The checks a `KvStore` passes: JSON values, copies, overwrite, delete, expiry, refused values. */
export function kvConformance(
  make: Make<KvStore>,
  options: KvConformanceOptions = {},
): ConformanceCheck[] {
  const ttl = options.ttl ?? 0.05
  const on = (name: string, body: (kv: KvStore, key: (k: string) => string) => Promise<void>) => ({
    name: `kv: ${name}`,
    run: async () => {
      const kv = await make()
      const prefix = unique()
      const used: string[] = []
      const key = (k: string): string => {
        const full = `${prefix}:${k}`
        used.push(full)
        return full
      }
      try {
        await body(kv, key)
      } finally {
        for (const k of used) await kv.delete(k)
      }
    },
  })
  return [
    on('a missing key is null', async (kv, key) => {
      same('get of a key never set', await kv.get(key('none')), null)
    }),
    on('values round-trip as JSON', async (kv, key) => {
      const values: unknown[] = [
        { n: 1, list: [1, 'x', true, null], nested: { a: { b: 'c' } } },
        [3, 2, 1],
        'text with "quotes", \\ and ü',
        0,
        -1.5,
        true,
        false,
        '',
      ]
      for (const [i, v] of values.entries()) {
        await kv.set(key(`v${i}`), v)
        same(`get after set(${JSON.stringify(v)})`, await kv.get(key(`v${i}`)), v)
      }
    }),
    on('a read is a copy', async (kv, key) => {
      await kv.set(key('copy'), { n: 1 })
      const read = await kv.get<{ n: number }>(key('copy'))
      if (read) read.n = 2
      same('a read after changing the one before', await kv.get(key('copy')), { n: 1 })
    }),
    on('set replaces the value', async (kv, key) => {
      await kv.set(key('k'), 'first')
      await kv.set(key('k'), { second: true })
      same('get after two sets', await kv.get(key('k')), { second: true })
    }),
    on('keys are exact strings', async (kv, key) => {
      await kv.set(key('Case/with spaces:ü'), 1)
      await kv.set(key('case/with spaces:ü'), 2)
      same('the first key', await kv.get(key('Case/with spaces:ü')), 1)
      same('the key differing in case', await kv.get(key('case/with spaces:ü')), 2)
    }),
    on('delete removes, and a missing key is no error', async (kv, key) => {
      await kv.set(key('gone'), 1)
      await kv.delete(key('gone'))
      same('get after delete', await kv.get(key('gone')), null)
      await kv.delete(key('never-set'))
    }),
    on('a value with a ttl expires', async (kv, key) => {
      await kv.set(key('short'), 'soon gone', { ttl: ttl === false ? 3600 : ttl })
      same('get before the ttl ends', await kv.get(key('short')), 'soon gone')
      await kv.set(key('kept'), 'stays')
      if (ttl === false) return
      await wait(ttl * 1000 + 50)
      same('get after the ttl', await kv.get(key('short')), null)
      same('a key set without a ttl', await kv.get(key('kept')), 'stays')
    }),
    on('a value that is not JSON rejects', async (kv, key) => {
      await rejects('set(a function)', () => kv.set(key('fn'), () => 1))
      await rejects('set(undefined)', () => kv.set(key('undef'), undefined))
    }),
  ]
}

const runResult = (what: string, r: RunResult, changes: number): void => {
  same(`${what}: changes`, r.changes, changes)
  if (typeof r.lastInsertRowid !== 'number') fail(what, 'lastInsertRowid is not a number')
}

/**
 * The checks a `Database` passes: rows as objects in column order, values, `run` results, errors, and the
 * optional `transaction`, `batch` and `dialect` when the driver has them. Plain SQL with `?` placeholders: a driver
 * for another dialect translates them, as it does for every query.
 */
export function databaseConformance(make: Make<Database>): ConformanceCheck[] {
  const on = tableCheck(make)
  return [
    on('run inserts and reports one change', async (db, t) => {
      runResult(
        'insert',
        await db.run(`INSERT INTO ${t} (id, name, score) VALUES (?, ?, ?)`, [1, 'a', 1.5]),
        1,
      )
    }),
    on('rows are objects in the order of the columns', async (db, t) => {
      await db.run(`INSERT INTO ${t} (id, name, score) VALUES (?, ?, ?)`, [1, 'Ann', 2.5])
      same('the row', await db.query(`SELECT score, name, id FROM ${t}`), [
        { score: 2.5, name: 'Ann', id: 1 },
      ])
    }),
    on('values round-trip, and undefined is NULL', async (db, t) => {
      const text = 'quotes \' " and ü, 🦀'
      await db.run(`INSERT INTO ${t} (id, name, score) VALUES (?, ?, ?)`, [1, text, -0.25])
      await db.run(`INSERT INTO ${t} (id, name, score) VALUES (?, ?, ?)`, [2, null, undefined])
      same('the rows', await db.query(`SELECT id, name, score FROM ${t} ORDER BY id`), [
        { id: 1, name: text, score: -0.25 },
        { id: 2, name: null, score: null },
      ])
    }),
    on('a query without rows is an empty list', async (db, t) => {
      same('no rows', await db.query(`SELECT id FROM ${t} WHERE id = ?`, [42]), [])
    }),
    on('run counts the rows it changed', async (db, t) => {
      for (const id of [1, 2, 3])
        await db.run(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [id, 'x'])
      runResult('update', await db.run(`UPDATE ${t} SET name = ? WHERE id > ?`, ['y', 1]), 2)
      runResult('delete', await db.run(`DELETE FROM ${t} WHERE id = ?`, [3]), 1)
    }),
    on('bad SQL rejects', async (db, t) => {
      await rejects('a query on a missing table', () => db.query(`SELECT * FROM ${t}_missing`))
      await rejects('a statement with a syntax error', () => db.run(`INSERT INTO ${t} VALUES (`))
    }),
    on('dialect, when given, names the SQL', async (db) => {
      if (db.dialect !== undefined && (typeof db.dialect !== 'string' || db.dialect === ''))
        fail('dialect', `expected a name, got ${JSON.stringify(db.dialect)}`)
    }),
    ...atomicChecks(on),
  ]
}

type TableCheck = (
  name: string,
  body: (db: Database, table: string) => Promise<void>,
) => ConformanceCheck

/** A check on a table of its own, created before and dropped after. */
const tableCheck =
  (make: Make<Database>): TableCheck =>
  (name, body) => ({
    name: `db: ${name}`,
    run: async () => {
      const db = await make()
      const table = unique().replace(/-/g, '_')
      await db.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, name TEXT, score REAL)`)
      try {
        await body(db, table)
      } finally {
        await db.run(`DROP TABLE ${table}`)
      }
    },
  })

const names = async (db: Database, table: string): Promise<unknown[]> =>
  (await db.query<{ name: unknown }>(`SELECT name FROM ${table} ORDER BY id`)).map((r) => r.name)

/** The checks of the optional `transaction` and `batch`: each passes when the driver has none. */
function atomicChecks(on: TableCheck): ConformanceCheck[] {
  return [
    on('a transaction commits what it ran, and returns its value', async (db, t) => {
      if (!db.transaction) return
      const out = await db.transaction(async (tx) => {
        await tx.run(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [1, 'in'])
        same('a read inside the transaction', await names(tx, t), ['in'])
        return 'value'
      })
      same('what transaction() returned', out, 'value')
      same('the rows after commit', await names(db, t), ['in'])
    }),
    on('a transaction that throws rolls back, and the error goes on', async (db, t) => {
      if (!db.transaction) return
      const thrown = new Error('undo')
      const got = await rejects(
        'a transaction that throws',
        () =>
          db.transaction?.(async (tx) => {
            await tx.run(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [1, 'undone'])
            throw thrown
          }) ?? Promise.resolve(),
      )
      if (got !== thrown) fail('the rejection', 'expected the error the transaction threw')
      same('the rows after rollback', await names(db, t), [])
    }),
    on('statements outside a transaction never land in it', async (db, t) => {
      if (!db.transaction) return
      let outside: Promise<unknown> = Promise.resolve()
      await rejects(
        'a transaction that throws',
        () =>
          db.transaction?.(async (tx) => {
            await tx.run(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [1, 'undone'])
            // Started while the transaction is open: it must not be rolled back with it.
            outside = db.run(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [2, 'outside'])
            await wait(10)
            throw new Error('undo')
          }) ?? Promise.resolve(),
      )
      await outside
      same('the rows', await names(db, t), ['outside'])
    }),
    on('a batch runs in order and reports each statement', async (db, t) => {
      if (!db.batch) return
      const results = await db.batch([
        { sql: `INSERT INTO ${t} (id, name) VALUES (?, ?)`, params: [1, 'a'] },
        { sql: `INSERT INTO ${t} (id, name) VALUES (?, ?)`, params: [2, 'b'] },
        { sql: `UPDATE ${t} SET name = ? WHERE id = ?`, params: ['c', 1] },
        { sql: `SELECT id, name FROM ${t} WHERE id = ?`, params: [1] },
      ])
      same('results', results.length, 4)
      for (const [i, r] of results.slice(0, 3).entries()) runResult(`statement ${i + 1}`, r, 1)
      const given = [[], [], [], [{ id: 1, name: 'c' }]]
      same(
        'the rows of each statement',
        results.map((r) => r.rows),
        given,
      )
      same('the rows', await names(db, t), ['c', 'b'])
      same('an empty batch', await db.batch([]), [])
    }),
    on('a batch with a failing statement changes nothing', async (db, t) => {
      if (!db.batch) return
      await rejects(
        'a batch whose second statement fails',
        () =>
          db.batch?.([
            { sql: `INSERT INTO ${t} (id, name) VALUES (?, ?)`, params: [1, 'a'] },
            { sql: `INSERT INTO ${t} (id, name) VALUES (?, ?)`, params: [1, 'same id'] },
          ]) ?? Promise.resolve(),
      )
      same('the rows', await names(db, t), [])
    }),
  ]
}

const bytesOf = async (body: ReadableStream<Uint8Array>): Promise<number[]> => [
  ...new Uint8Array(await new Response(body).arrayBuffer()),
]

/**
 * The checks a `FileStore` passes: bodies of every kind, size, type, etag, `text()`, `json()`, delete, list, and whole
 * files while others write them.
 */
export function fileStoreConformance(make: Make<FileStore>): ConformanceCheck[] {
  const on = (
    name: string,
    body: (files: FileStore, key: (k: string) => string) => Promise<void>,
  ) => ({
    name: `files: ${name}`,
    run: async () => {
      const files = await make()
      const prefix = `${unique()}/`
      const key = (k: string): string => prefix + k
      try {
        await body(files, key)
      } finally {
        for (const k of await files.list(prefix)) await files.delete(k)
      }
    },
  })
  return [
    on('a missing file is null', async (files, key) => {
      // A part of a stored key is a key like any other, with nothing there. So is a name no file can have.
      await files.put(key('dir/a.txt'), 'a')
      for (const k of ['none.txt', 'dir', 'dir/a.txt/b', 'n'.repeat(300)])
        same(`get of a key never put (${k})`, await files.get(key(k)), null)
    }),
    on('a string body, its size, type and text', async (files, key) => {
      await files.put(key('a.txt'), 'héllo', { type: 'text/plain' })
      const f = (await files.get(key('a.txt'))) ?? fail('get after put', 'null')
      same('size (bytes)', f.size, 6)
      same('type', f.type, 'text/plain')
      if (typeof f.etag !== 'string' || f.etag === '') fail('etag', 'expected a non-empty string')
      same('text()', await f.text(), 'héllo')
    }),
    on('bytes, buffers and streams', async (files, key) => {
      const data = [0, 1, 2, 250, 255]
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(data.slice(0, 2)))
          c.enqueue(new Uint8Array(data.slice(2)))
          c.close()
        },
      })
      const bodies = { bytes: new Uint8Array(data), buffer: new Uint8Array(data).buffer, stream }
      for (const [kind, body] of Object.entries(bodies)) {
        await files.put(key(kind), body)
        const f = (await files.get(key(kind))) ?? fail(`get of a ${kind} body`, 'null')
        same(`the ${kind} body`, await bytesOf(f.body), data)
        same(`the ${kind} size`, f.size, data.length)
      }
    }),
    on('json()', async (files, key) => {
      await files.put(key('a.json'), JSON.stringify({ a: [1, 2] }), { type: 'application/json' })
      const f = (await files.get(key('a.json'))) ?? fail('get after put', 'null')
      same('json()', await f.json(), { a: [1, 2] })
    }),
    on('put replaces the file, its type and its etag', async (files, key) => {
      await files.put(key('f'), 'one', { type: 'text/plain' })
      const before = (await files.get(key('f'))) ?? fail('get after put', 'null')
      await before.text()
      await files.put(key('f'), 'second version')
      const after = (await files.get(key('f'))) ?? fail('get after the second put', 'null')
      same('text after the second put', await after.text(), 'second version')
      same('type after a put without one', after.type, undefined)
      if (after.etag === before.etag) fail('etag', 'the same after the file changed')
    }),
    on('delete removes, and a missing key is no error', async (files, key) => {
      await files.put(key('gone'), 'x')
      await files.delete(key('gone'))
      same('get after delete', await files.get(key('gone')), null)
      await files.delete(key('never-put'))
    }),
    on('list gives the keys under a prefix, sorted', async (files, key) => {
      for (const k of ['b/2', 'a', 'b/1', 'c']) await files.put(key(k), k)
      same('list(prefix)', await files.list(key('b/')), [key('b/1'), key('b/2')])
      same('list(the whole prefix)', await files.list(key('')), [
        key('a'),
        key('b/1'),
        key('b/2'),
        key('c'),
      ])
      same('list(a prefix with no keys)', await files.list(key('z')), [])
    }),
    on('a file is whole while others write it', async (files, key) => {
      const k = key('shared.txt')
      // Each body has a letter, a length and a type of its own.
      const bodies = Array.from({ length: 20 }, (_, i) =>
        String.fromCharCode(97 + i).repeat(100_000 - 1_000 * i),
      )
      const read = async (what: string) => {
        const f = (await files.get(k)) ?? fail(what, 'null')
        const text = await f.text()
        if (!bodies.includes(text)) fail(what, `not one of the bodies: ${text.length} bytes`)
        return { type: f.type, letter: text[0] }
      }
      const writers = bodies.map(async (body) => {
        await files.put(k, body, { type: `text/x-${body[0]}` })
        await read('a read while others write')
      })
      // All to their end: a write that is still on its way would bring the key back after the clean-up.
      for (const w of await Promise.allSettled(writers)) if (w.status === 'rejected') throw w.reason
      const { type, letter } = await read('the file after all writes')
      same('its type', type, `text/x-${letter}`)
    }),
  ]
}

export interface PubSubConformanceOptions {
  /** How long a check waits for a message to arrive (ms). Default 2000. */
  timeout?: number
  /** How long a check waits for a message that must not arrive (ms). Default 50. */
  settle?: number
}

/** What one subscription heard, and a wait for the next messages. */
interface Heard {
  messages: string[]
  /** Resolves once `n` messages have arrived; fails after the timeout. */
  until(n: number, what: string): Promise<void>
  stop: () => void
}

/**
 * The checks a `PubSub` passes: delivery to every subscriber (on another client too), topics kept apart, order per
 * publisher, text as sent, unsubscribe. `make` gives a client of the same broker each time: two calls are two
 * instances of the app.
 */
export function pubsubConformance(
  make: Make<PubSub>,
  options: PubSubConformanceOptions = {},
): ConformanceCheck[] {
  const timeout = options.timeout ?? 2000
  const settle = options.settle ?? 50
  const listen = (ps: PubSub, topic: string): Heard => {
    const messages: string[] = []
    let wake: (() => void) | undefined
    const stop = ps.subscribe(topic, (m) => {
      messages.push(m)
      wake?.()
    })
    const until = async (n: number, what: string): Promise<void> => {
      const end = Date.now() + timeout
      while (messages.length < n) {
        const left = end - Date.now()
        if (left <= 0)
          fail(what, `expected ${n} message(s) within ${timeout} ms, got ${messages.length}`)
        await new Promise<void>((r) => {
          wake = r
          setTimeout(r, Math.min(left, 20))
        })
      }
    }
    return { messages, until, stop }
  }
  const on = (name: string, body: (ps: PubSub, topic: (t: string) => string) => Promise<void>) => ({
    name: `pubsub: ${name}`,
    run: async () => {
      const prefix = unique()
      await body(await make(), (t) => `${prefix}:${t}`)
    },
  })
  return [
    on(
      "a message reaches every subscriber of its topic, the publisher's own too",
      async (ps, topic) => {
        const a = listen(ps, topic('t'))
        const b = listen(ps, topic('t'))
        const other = listen(await make(), topic('t'))
        try {
          await ps.publish(topic('t'), 'hello')
          await a.until(1, 'the first subscriber')
          await b.until(1, 'the second subscriber')
          await other.until(1, 'a subscriber on another client')
          same(
            'what each heard',
            [a.messages, b.messages, other.messages],
            [['hello'], ['hello'], ['hello']],
          )
        } finally {
          for (const h of [a, b, other]) h.stop()
        }
      },
    ),
    on('a message reaches only the subscribers of its topic', async (ps, topic) => {
      const mine = listen(ps, topic('mine'))
      const theirs = listen(ps, topic('theirs'))
      try {
        await ps.publish(topic('mine'), 'x')
        await mine.until(1, 'the subscriber of the topic')
        await wait(settle)
        same('what a subscriber of another topic heard', theirs.messages, [])
      } finally {
        mine.stop()
        theirs.stop()
      }
    }),
    on('messages of one publisher arrive in the order sent', async (ps, topic) => {
      const sub = listen(await make(), topic('order'))
      try {
        const sent = Array.from({ length: 20 }, (_, i) => `m${i}`)
        for (const m of sent) await ps.publish(topic('order'), m)
        await sub.until(sent.length, 'the subscriber')
        same('the order heard', sub.messages, sent)
      } finally {
        sub.stop()
      }
    }),
    on('text arrives as it was sent', async (ps, topic) => {
      const sent = [
        '',
        ' ',
        'line\nbreak',
        '{"json":[1,"two"]}',
        'quotes " and \\ ü ✓ 😀',
        'x'.repeat(65_536),
      ]
      const sub = listen(ps, topic('text'))
      try {
        for (const m of sent) await ps.publish(topic('text'), m)
        await sub.until(sent.length, 'the subscriber')
        same('the text heard', sub.messages, sent)
      } finally {
        sub.stop()
      }
    }),
    on('after unsubscribe nothing arrives', async (ps, topic) => {
      const gone = listen(ps, topic('t'))
      const kept = listen(ps, topic('t'))
      try {
        gone.stop()
        await ps.publish(topic('t'), 'after')
        await kept.until(1, 'the subscriber still there')
        await wait(settle)
        same('what the unsubscribed handler heard', gone.messages, [])
      } finally {
        kept.stop()
      }
    }),
  ]
}
