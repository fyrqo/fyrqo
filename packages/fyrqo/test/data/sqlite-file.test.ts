/**
 * Several stores on one SQLite file (`ctx.db`, `ctx.kv`, named stores, other processes). SQLite lets one of them write
 * at a time: the others wait for their turn, and the process goes on with everything else meanwhile.
 */

import { Database as Connection } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Database, sqlite, sqliteKv } from '../../src/data/index.ts'
import { enter, leave, patiently } from '../../src/data/turns.ts'

const folders: string[] = []
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const newFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-sqlite-'))
  folders.push(dir)
  return join(dir, 'app.db')
}

/** A copy of the file alone, without the ones SQLite keeps beside it. */
const copyOf = (file: string): string => {
  const copy = newFile()
  copyFileSync(file, copy)
  return copy
}

const transaction = <T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> => {
  if (!db.transaction) throw new Error('no transactions')
  return db.transaction(fn)
}

/** The longest time the event loop stood still while `work` ran, in ms. A wait inside SQLite makes it 5 s. */
async function longestPause(work: () => Promise<unknown>): Promise<number> {
  let longest = 0
  let last = performance.now()
  const beat = (): void => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
  }
  const timer = setInterval(beat, 5)
  try {
    await work()
  } finally {
    clearInterval(timer)
  }
  beat()
  return longest
}

/** The lock of another program on `file`, from now until the returned function runs. */
function otherWriter(file: string): () => void {
  const other = new Connection(file)
  other.run('BEGIN IMMEDIATE')
  return () => {
    other.run('COMMIT')
    other.close()
  }
}

test('ctx.kv writes while a transaction on the same file awaits: both succeed, and the process never stops', async () => {
  const file = newFile()
  const db = sqlite(file)
  const kv = sqliteKv(file)
  await db.run('CREATE TABLE stock (sku TEXT PRIMARY KEY, n INTEGER)')
  await db.run("INSERT INTO stock VALUES ('a', 10)")
  await kv.set('session', 'old')
  await kv.set('expired', 1, { ttl: 0.001 })
  const order: string[] = []
  const buy = (name: string) =>
    transaction(db, async (tx) => {
      await tx.run("UPDATE stock SET n = n - 1 WHERE sku = 'a'")
      await Bun.sleep(50)
      await tx.run("UPDATE stock SET n = n - 1 WHERE sku = 'a'")
      order.push(name)
    })
  const pause = await longestPause(async () => {
    const all: Promise<unknown>[] = [buy('first buy'), buy('second buy')]
    await Bun.sleep(10)
    all.push(
      kv.set('session', 'new').then(() => order.push('set')),
      kv.increment?.('visits', { ttl: 60 }).then(() => order.push('increment')) ??
        Promise.reject(new Error('no counter')),
      kv.delete('gone').then(() => order.push('delete')),
      db.run("UPDATE stock SET n = n + 100 WHERE sku = 'a'").then(() => order.push('run')),
    )
    // Reads don't wait: they see what is committed. An expired key is null, and its row is left to a later write.
    expect(await kv.get('session')).toBe('old')
    expect(await kv.get('expired')).toBeNull()
    order.push('reads')
    await Promise.all(all)
  })
  // Single writes go before the transaction that waits as well, those of one store in their order.
  const kvOnly = order.filter((o) => o !== 'run')
  expect(kvOnly).toEqual(['reads', 'first buy', 'set', 'increment', 'delete', 'second buy'])
  expect(order.at(-1)).toBe('second buy')
  expect(await db.query('SELECT n FROM stock')).toEqual([{ n: 106 }])
  expect(await kv.get('session')).toBe('new')
  expect(await kv.get('visits')).toBe(1)
  expect(pause).toBeLessThan(1000)
})

test('while another program writes to the file, writes wait in their order, and the process never stops', async () => {
  const file = newFile()
  const db = sqlite(file)
  const kv = sqliteKv(file)
  await db.run('CREATE TABLE log (what TEXT)')
  await kv.set('n', 0)
  const release = otherWriter(file)
  const log = (what: string) => ({ sql: 'INSERT INTO log VALUES (?)', params: [what] })
  const pause = await longestPause(async () => {
    const all: Promise<unknown>[] = [
      db.run(log('run').sql, log('run').params),
      db.batch?.([log('batch 1'), log('batch 2')]) ?? Promise.reject(new Error('no batch')),
      transaction(db, (tx) => tx.run(log('transaction').sql, log('transaction').params)),
    ]
    for (let n = 1; n <= 20; n++) all.push(kv.set('n', n))
    await Bun.sleep(60)
    expect(await kv.get('n')).toBe(0)
    release()
    // Its lock is gone, and still a later write does not overtake the ones that wait.
    all.push(kv.set('n', 'last'))
    await Promise.all(all)
  })
  expect(await db.query('SELECT what FROM log')).toEqual([
    { what: 'run' },
    { what: 'batch 1' },
    { what: 'batch 2' },
    { what: 'transaction' },
  ])
  expect(await kv.get('n')).toBe('last')
  expect(pause).toBeLessThan(1000)
})

test('a file that exists keeps its journal mode, and is opened while another program writes to it', async () => {
  const file = newFile()
  const first = new Connection(file)
  first.run('CREATE TABLE posts (title TEXT)')
  first.close()
  const release = otherWriter(file)
  const rows = Promise.all([sqlite(file).query('SELECT * FROM posts'), sqliteKv(file).get('x')])
  await Bun.sleep(40)
  release()
  expect(await rows).toEqual([[], null])
  const db = sqlite(file)
  await db.run("INSERT INTO posts VALUES ('hello')")
  // So a plain copy of the file has everything, as it always had.
  expect(await db.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'delete' }])
  expect(await sqlite(copyOf(file)).query('SELECT * FROM posts')).toEqual([{ title: 'hello' }])
})

test('a database that can only be read is read', async () => {
  const file = newFile()
  const first = new Connection(file)
  first.run("CREATE TABLE posts AS SELECT 'hello' AS title")
  first.close()
  chmodSync(file, 0o444)
  expect(await sqlite(file).query('SELECT * FROM posts')).toEqual([{ title: 'hello' }])
})

test('a new file is in WAL mode, and SQLite writes a whole copy of it while it is in use', async () => {
  const file = newFile()
  const db = sqlite(file)
  await db.run('CREATE TABLE posts (title TEXT)')
  await db.run("INSERT INTO posts VALUES ('hello')")
  expect(await db.query('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }])
  const backup = join(file, '..', 'backup.db')
  await db.run(`VACUUM INTO '${backup}'`)
  expect(await sqlite(copyOf(backup)).query('SELECT * FROM posts')).toEqual([{ title: 'hello' }])
})

test('a new file gets its folder, which a fresh checkout lacks', async () => {
  const folder = join(newFile(), '..', 'data', 'shop')
  const kv = sqliteKv(join(folder, 'app.db'))
  await kv.set('session', 'new')
  expect(await sqliteKv(join(folder, 'app.db')).get('session')).toBe('new')
  // What keeps the folder from being made is named, with its path.
  writeFileSync(join(folder, 'notes'), '')
  await expect(sqlite(join(folder, 'notes', 'app.db')).run('SELECT 1')).rejects.toThrow('notes')
})

test('a new database is said once, with its whole path', async () => {
  const folder = join(newFile(), '..')
  const code = `import { sqlite, sqliteKv } from ${JSON.stringify(import.meta.resolve('../../src/data/index.ts'))}
    await sqliteKv('data/app.db').get('a')
    await sqlite('data/app.db').run('CREATE TABLE IF NOT EXISTS a (b)')
    await sqlite().query('SELECT 1')`
  const said = (): string => {
    const run = Bun.spawnSync([process.execPath, '-e', code], { cwd: folder })
    expect(run.exitCode).toBe(0)
    return run.stderr.toString()
  }
  const file = join(realpathSync(folder), 'data', 'app.db')
  expect(said()).toBe(`[fyrqo] new, empty database: ${file}\n`)
  expect(said()).toBe('')
})

test('a file that cannot be opened leaves no folder behind when its path names none', () => {
  const folder = join(newFile(), '..')
  mkdirSync(join(folder, 'taken.db'))
  const code = `import { sqlite } from ${JSON.stringify(import.meta.resolve('../../src/data/index.ts'))}
    await sqlite('taken.db').run('SELECT 1').catch(() => console.log('refused'))`
  const run = Bun.spawnSync([process.execPath, '-e', code], { cwd: folder })
  expect(run.stdout.toString().trim()).toBe('refused')
  expect(readdirSync(folder)).toEqual(['taken.db'])
})

test('two named stores on one file: a read inside the transaction of the other does not wait for it', async () => {
  const file = newFile()
  const main = sqlite(file)
  const reports = sqlite(file)
  await main.run('CREATE TABLE posts (title TEXT)')
  await transaction(main, async (tx) => {
    await tx.run("INSERT INTO posts VALUES ('draft')")
    expect(await reports.query('SELECT * FROM posts')).toEqual([])
  })
  expect(await reports.query('SELECT * FROM posts')).toEqual([{ title: 'draft' }])
})

test('a write that waits too long says that the file is locked, and nothing hangs', async () => {
  const busy = newFile()
  const shared = newFile()
  const locked = sqlite(busy)
  await locked.run('CREATE TABLE log (what TEXT)')
  const release = otherWriter(busy)
  const db = sqlite(shared)
  const kv = sqliteKv(shared)
  await kv.set('n', 1)
  const start = performance.now()
  const failed = (p: Promise<unknown>): Promise<string> =>
    p.then(
      () => 'went through',
      (e: unknown) => String(e),
    )
  const pause = await longestPause(async () => {
    const outcomes = await Promise.all([
      failed(locked.run("INSERT INTO log VALUES ('one')")),
      failed(locked.run("INSERT INTO log VALUES ('two')")),
      failed(transaction(locked, async () => 'not reached')),
      // Inside a transaction, a write through another store of the same file waits for that transaction.
      transaction(db, async (tx) => {
        await tx.run('CREATE TABLE kept (n INTEGER)')
        const both = await Promise.all([failed(kv.set('n', 2)), failed(kv.set('n', 3))])
        return both.join()
      }),
    ])
    for (const o of outcomes) expect(o).toContain('database is locked')
  })
  const waited = performance.now() - start
  expect(waited).toBeGreaterThan(4900)
  expect(waited).toBeLessThan(9000)
  expect(pause).toBeLessThan(1000)
  // Afterwards everything works again.
  release()
  await locked.run("INSERT INTO log VALUES ('three')")
  expect(await locked.query('SELECT * FROM log')).toEqual([{ what: 'three' }])
  await kv.set('n', 4)
  expect(await kv.get('n')).toBe(4)
  expect(await db.query('SELECT * FROM kept')).toEqual([])
}, 15_000)

test('a transaction that waited too long and opened without the turn still has its connection to itself', async () => {
  const file = newFile()
  const db = sqlite(file)
  await db.run('CREATE TABLE log (what TEXT)')
  // Somebody has the turn, and not SQLite's lock (another program had that until a moment ago).
  await enter(file, 'short')
  const opened = Promise.withResolvers<void>()
  const end = Promise.withResolvers<void>()
  const undone = transaction(db, async (tx) => {
    await tx.run("INSERT INTO log VALUES ('undone')")
    opened.resolve()
    await end.promise
    throw new Error('the body fails')
  })
  await opened.promise
  const later = [
    db.run("INSERT INTO log VALUES ('statement')"),
    transaction(db, (tx) => tx.run("INSERT INTO log VALUES ('transaction')")),
  ]
  leave(file)
  await Bun.sleep(40)
  end.resolve()
  await expect(undone).rejects.toThrow('the body fails')
  await Promise.all(later)
  expect(await db.query('SELECT what FROM log')).toEqual([
    { what: 'statement' },
    { what: 'transaction' },
  ])
}, 15_000)

test('turns: one at a time, statements before transactions, and who gives up leaves the line', async () => {
  const what = {}
  const long = (): number => 10_000
  const order: string[] = []
  const wait = (name: string, as: 'short' | 'long') =>
    enter(what, as, long).then((mine) => order.push(`${name} ${mine}`))
  expect(await enter(what, 'long', long)).toBe(true)
  const all = [wait('transaction', 'long'), wait('a', 'short')]
  const start = performance.now()
  expect(await enter(what, 'short', () => 20 - (performance.now() - start))).toBe(false)
  all.push(wait('b', 'short'))
  await Bun.sleep(1)
  expect(order).toEqual([])
  for (const next of ['a', 'b', 'transaction']) {
    leave(what)
    await Bun.sleep(1)
    expect(order.at(-1)).toBe(`${next} true`)
  }
  await Promise.all(all)
  leave(what)
  // Free again: no waiting.
  expect(await enter(what, 'short', () => 0)).toBe(true)
  leave(what)
})

test('turns: only a locked file is tried again', async () => {
  let tries = 0
  const from = performance.now()
  const failing = patiently(
    () => 30 - (performance.now() - from),
    () => {
      tries++
      throw Object.assign(new Error('database is locked'), { errcode: 517 })
    },
  )
  await expect(failing).rejects.toThrow('locked')
  expect(tries).toBeGreaterThan(2)
  tries = 0
  const other = patiently(
    () => 1000,
    () => {
      tries++
      throw Object.assign(new Error('constraint failed'), { errcode: 19 })
    },
  )
  await expect(other).rejects.toThrow('constraint')
  expect(tries).toBe(1)
})
