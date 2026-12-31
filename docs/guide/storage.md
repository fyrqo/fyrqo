---
title: Storage
description: ctx.kv, ctx.db and ctx.files, a key-value store, SQL database and file store with the same API on both runtimes, from SQLite and a folder to Cloudflare KV, D1 and R2, named stores, transactions and batches, and drivers of your own with a conformance suite.
section: Data & server
order: 12
---

# Storage

Every loader, action, endpoint, hook and [job](/docs/jobs) gets `ctx.kv` and `ctx.db`. The code is the same on the TS and Rust runtimes; the driver is an [option](/docs/config).

```ts title="src/routes/api/notes/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'

export async function GET(ctx: RequestContext) {
  const notes = await ctx.db.query('SELECT id, text FROM notes ORDER BY id')
  const views = ((await ctx.kv.get<number>('notes:views')) ?? 0) + 1
  await ctx.kv.set('notes:views', views, { ttl: 3600 })
  return json({ notes, views })
}
```

- `ctx.kv.get(key)`, `set(key, value, { ttl })` (seconds), `delete(key)`: JSON values. A missing key is `null`.
- `ctx.db.query(sql, params)` returns rows as objects; `run(sql, params)` returns `{ changes, lastInsertRowid }`. Use `?` placeholders. For portable SQLite bindings use strings, numbers, booleans or null. Encode arrays and objects as JSON first. To return a binary value in portable JSON use SQL `hex(column)` because native byte buffers differ between drivers.
- One text is one statement. SQLite refuses a text with a second one (a schema file, say) and runs none of it: give each statement to `batch`.
- `ctx.db.batch(statements)` and `transaction(fn)` write atomically, and `ctx.db.dialect` names the SQL ([Transactions and batches](#transactions-and-batches)).
- `ctx.kvs.<name>` and `ctx.dbs.<name>` are more stores, by name ([Named stores](#named-stores)), and any store can be a driver of your own ([Your own driver](#your-own-driver)).

| Driver | `kv` | `db` | Where |
| --- | --- | --- | --- |
| `memory` *(default)* | yes | — | anywhere, per process |
| `sqlite` | yes | yes | Bun, Node 22.13+, Deno 2.2+, the Rust server (`path`, or `:memory:`; a missing folder is made) |
| `cloudflare-kv` | yes | — | Cloudflare, both runtimes (`binding`) |
| `d1` | — | yes | Cloudflare, both runtimes (`binding`) |

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
  },
})
```

`ctx.db` is off unless configured. Workers KV keeps values at least 60 seconds when a `ttl` is set.

A relative `path`, such as `data/app.db`, starts in the folder the server is started in, on both runtimes. In a
container that is its `WORKDIR`. `fyrqo dev`, `fyrqo preview`, `fyrqo start` and `loadApp()` in tests use the app's
folder. The build itself stores no path of the machine it ran on. If a service manager starts your server in another
folder, set its working directory, or write an absolute path. Do not start it in `dist`, which the next build replaces.

A server that finds no file at the path begins an empty database, and says so in the log with the whole path:

```text
[fyrqo] new, empty database: /srv/shop/data/app.db
```

## The files of a SQLite database

A new database gets SQLite's WAL mode, in which reads and the one writer do not wait for each other. A database that
exists keeps the mode it has, and one that can only be read is read. In WAL mode:

- The latest changes are in `app.db-wal`, beside `app.db-shm`. The server needs a folder that it can write to, on a local
  disk: WAL does not work on a network file system.
- **A copy of `app.db` alone is no backup.** Let SQLite write one while the server runs, into a new file:
  `sqlite3 data/app.db ".backup data/backup.db"`, or `await ctx.db.run("VACUUM INTO 'data/backup.db'")` in a
  [job](/docs/jobs).

To change the mode of a file, stop the server and run `sqlite3 data/app.db "PRAGMA journal_mode = WAL"` (or `DELETE`).

## Transactions and batches

`batch` runs statements in order, all of them or none. It is portable (both runtimes, SQLite and D1). `ctx.db` has the
type of your driver, so TypeScript knows whether it has `batch` and `transaction` (the table below). A plain `Database`
may lack both: ask first, with `if (db.batch)`. The driver is the one in the config that `fyrqo sync` last read. If yours
names another one in production, write the functions that run on both for a `Database`.

```ts title="src/routes/api/orders/+server.ts"
import type { RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const { id, items } = await ctx.request.json()
  await ctx.db.batch([
    { sql: 'INSERT INTO orders (id) VALUES (?)', params: [id] },
    ...items.map((sku: string) => ({ sql: 'UPDATE stock SET n = n - 1 WHERE sku = ?', params: [sku] })),
  ])
  return new Response(null, { status: 201 })
}
```

Each statement reports `{ changes, lastInsertRowid, rows }`. `rows` are those of a `SELECT` or a `RETURNING`, so several
lists are one trip to the database, all from the same moment. Name their types in order:

```ts title="src/routes/api/dashboard/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'

type Order = { id: number; total: number }
type Count = { n: number }

export async function GET(ctx: RequestContext) {
  const [orders, open] = await ctx.db.batch<[Order, Count]>([
    { sql: 'SELECT id, total FROM orders ORDER BY id DESC LIMIT 10' },
    { sql: 'SELECT count(*) AS n FROM orders WHERE paid = ?', params: [0] },
  ])
  return json({ orders: orders.rows, open: open.rows[0]?.n ?? 0 })
}
```

`transaction(fn)` is for writes that depend on reads: it commits when `fn` resolves and rolls back when it throws
(the error goes on). Run the statements on `tx`, not `ctx.db`: the SQLite driver holds its connection for the
transaction, so a statement on `ctx.db` waits until it ends, and one made inside `fn` would wait forever. A
`transaction` inside one is a savepoint, undone alone.

```ts
export async function move(db: AppDatabase, from: string, to: string, amount: number) {
  return db.transaction(async (tx) => {
    const [row] = await tx.query<{ n: number }>('SELECT n FROM accounts WHERE id = ?', [from])
    if (!row || row.n < amount) throw error(409, 'Not enough')
    await tx.run('UPDATE accounts SET n = n - ? WHERE id = ?', [amount, from])
    await tx.run('UPDATE accounts SET n = n + ? WHERE id = ?', [amount, to])
    return row.n - amount
  })
}
```

For thousands of rows, use `batch` in place of a loop of `await ctx.db.run(…)`: it writes them in one go, much faster.
On the TypeScript runtime SQLite works in the server's own process. A loop lets other requests in every 10 ms, and a
`batch` keeps them waiting until it is done, so split a large one (1000 statements, say). A [job](/docs/jobs#where-jobs-run)
that writes a lot is best run in a process of its own (`--jobs only`).

Stores may share a SQLite file (`ctx.kv` and `ctx.db` in `data/app.db`), and the file has one writer at a time. While a
`ctx.db` transaction is open, `ctx.kv` still reads, and its writes wait for the end, at most five seconds. So keep slow
calls, to other services too, out of a transaction. A `ctx.kv` write made inside one would wait for itself: after the
five seconds it fails (`database is locked`). Write it afterwards, or give `ctx.kv` a file of its own.

| Driver | `batch` | `transaction` | `dialect` |
| --- | --- | --- | --- |
| `sqlite` | yes | yes | `'sqlite'` |
| `d1` | yes (D1's own batch) | — (D1 has none: use `batch`) | `'sqlite'` |
| your own driver | if it has one | if it has one | its own (`'postgres'`…) |

Each is optional in the `Database` interface, so code that runs on any driver checks first, as a query builder on top
does: `if (ctx.db.transaction) …`, `ctx.db.dialect === 'postgres'`. On the Rust runtime `batch` and `dialect`
compile; `transaction(fn)` is TS-only for now (the build says so), and Rust code calls
`Database::transaction` directly.

## Named stores

`kvs` and `dbs` add stores by name, next to `ctx.kv` and `ctx.db`: separate data, the same drivers.

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: {
    db: { driver: 'sqlite', path: 'data/app.db' },
    dbs: { analytics: { driver: 'sqlite', path: 'data/analytics.db' } },
    kvs: { cache: { driver: 'cloudflare-kv', binding: 'CACHE' } },
  },
})
```

```ts
await ctx.dbs.analytics.run('INSERT INTO views (path) VALUES (?)', [ctx.url.pathname])
await ctx.kvs.cache.set(`page:${slug}`, html, { ttl: 300 })
```

`fyrqo sync` writes their names into `.fyrqo/types/data.d.ts`, so `ctx.dbs.analytics` is typed and
`ctx.dbs.typo` is an error. Both runtimes have them (`ctx.kvs("cache")?` and `ctx.dbs("analytics")?` in Rust).

## Your own driver

`KvStore`, `Database` and `FileStore` (from `fyrqo/server`) are the interfaces every store implements, built-in or
not. A driver of your own (a package's, or your code over any client) is exported as `drivers` from
`src/hooks.ts`; each one takes the place of the `data` option of the same name, and `kvs` and `dbs` add named ones.
Two more go there: `pubsub`, the broker between [server instances](/docs/realtime#across-instances), and `queue`, where
[jobs](/docs/jobs#drivers) wait.
It runs on the TypeScript runtime. [The Rust one](#on-the-rust-runtime) takes a driver written in Rust:

<!-- TypeScript runtime only: a driver of the Rust server is written in Rust -->
```ts title="src/hooks.ts"
import type { Drivers } from 'fyrqo/server'
import { postgres } from '@acme/fyrqo-postgres' // any package, or your own file
import { redisKv } from './lib/redis-kv.ts'

export const drivers = {
  // A function is called once, on first use, with the host's variables and bindings.
  db: ({ env }) => postgres({ url: String(env.DATABASE_URL) }),
  kvs: { sessions: redisKv(String(process.env.REDIS_URL)) },
} satisfies Drivers
```

- **Typed.** `ctx.db` has the type of the driver, extra methods included (`ctx.db.listen(…)` for a driver that has
  one), with no cast: `fyrqo sync` (and `dev`, `build`) records `drivers` in `.fyrqo/types/data.d.ts`. Write
  `satisfies Drivers`, not `: Drivers`, so the driver's own type is kept.
- **Everywhere the app runs.** `src/hooks.ts` is bundled into the server: `fyrqo dev`, the built server, and every
  JS adapter (Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda). On Cloudflare, `platformContext()` in
  `src/worker.ts` gets the same drivers. Sessions with `store: 'kv'`, rate limits, idempotency keys and the
  `database` [job queue](/docs/jobs) use `ctx.kv` and `ctx.db`, so they use your driver too.
- **Why not `fyrqo.config.ts`.** The config's options reach the built server as JSON, where an object loses its
  methods; a driver there is refused when the config is read, with where it goes. Secrets stay out of the build too:
  a driver function reads them when the driver is created.
- **A function or an object.** A function gets `{ env }`: the host's bindings (Workers `env`) over the process
  environment. Named driver functions run when the request or job first reads that particular store.
  Listing names with `Object.keys(ctx.dbs)` leaves connections unopened. An object is used as it is: open its
  connection lazily, since the module is also loaded by the build.
- **Listen to your client's errors.** Most clients of a server (Redis, Postgres) report a lost connection as an `error`
  event. Without a listener (`client.on('error', …)`, on each client) that event ends the server process.
- A driver that isn't a store (a `Database` without `run`…) fails on first use, naming what it lacks.
- **The driver wins** over a `data` option of the same name, with a warning until you remove the option:

  ```text
  [fyrqo] `data.db` in fyrqo.config.ts is replaced by `drivers.db` in src/hooks.ts
  ```

`ctx.db` stays a thin SQL interface: `?` placeholders, rows as objects. A driver for another database translates the
placeholders (Postgres' `$1`) and says its `dialect`; an ORM or query builder gets its own connection, or wraps
`ctx.db`. Fyrqo ships the interfaces and the built-in drivers (memory, SQLite, a folder, and Cloudflare's KV, D1 and
R2), not drivers for other products: those are their own packages.

### On the Rust runtime

A driver is a Rust type implementing the same traits, `fyrqo::data::KvStore`, `Database` (with optional `dialect`,
`batch` and `transaction`) or `FileStore`, given to the app where it is built:

```rust
let app = App::builder()
    .db(Arc::new(acme_postgres::Postgres::connect(&url)?))
    .named_kv("sessions", Arc::new(MyRedis::new(redis)))
    // routes, options…
    .build()?;
```

For a generated server, select a public factory in the application crate or a member of its Cargo
workspace. Use the crate's Rust identifier (a dash in the package name becomes an underscore).
A nested module path works too.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  data: {
    kvs: { scratch: { driver: { rust: 'server::scratch' } } }, // the crate `server`
    db: { driver: 'sqlite', path: 'data/app.db' },
  },
})
```

```rust title="server/src/lib.rs"
pub fn scratch() -> std::sync::Arc<dyn fyrqo::data::KvStore> {
    std::sync::Arc::new(fyrqo::data::MemoryKv::new())
}
```

The generated builder calls each factory without arguments once per application instance. Return
`Arc<dyn fyrqo::data::KvStore>` for `kv` and `kvs.<name>`, `Arc<dyn fyrqo::data::Database>` for `db` and
`dbs.<name>`, and `Arc<dyn fyrqo::data::FileStore>` for `files`. Cargo checks the signature. The factory
owns its connection settings. Keep secrets in the runtime environment. Options for built-ins such as
`path` and `binding` cannot be attached to a Rust factory. For a Worker, the crate must also support
the Worker target.

In `fyrqo dev` TypeScript answers after each save, also with the Rust runtime. For that and for a TypeScript deployment, provide the
corresponding driver in the hooks file. Use explicit keys in an exported object literal so the
compiler can check each pairing.

```ts title="src/hooks.ts"
import type { Drivers } from 'fyrqo/server'
import { scratch } from './scratch.ts'

export const drivers = { kvs: { scratch } } satisfies Drivers
```

The [Rust example](https://github.com/fyrqo/fyrqo/tree/main/examples/rust-app) exercises the same
`ctx.kvs.scratch` operations with each implementation. The compiler removes driver-only imports while
continuing to check other hooks. A missing TS implementation fails when a TS request accesses that store.
A missing Rust counterpart fails the portability check. Use `portable: false` for TS-only apps.

### Testing a driver

`fyrqo/test/drivers` has the checks the built-in drivers pass, for any test runner. Run them on yours:

```ts title="test/drivers.test.ts"
import { test } from 'bun:test'
import { databaseConformance, kvConformance } from 'fyrqo/test/drivers'
import { postgres } from '../src/lib/postgres.ts'
import { redisKv } from '../src/lib/redis-kv.ts'

const db = () => postgres({ url: String(process.env.TEST_DATABASE_URL) })
const kv = () => redisKv(String(process.env.TEST_REDIS_URL))
for (const c of databaseConformance(db)) test(c.name, c.run)
for (const c of kvConformance(kv, { ttl: 1 })) test(c.name, c.run)
```

- `kvConformance(make, { ttl })`: JSON values round-trip, reads are copies, `set` replaces, keys are exact, `delete`
  of a missing key is fine, a `ttl` expires (`ttl: false` skips the wait, for a store whose shortest TTL is long),
  and a value that isn't JSON rejects.
- `databaseConformance(make)`: rows are objects in column order, values and `NULL` round-trip, `run` counts changes,
  bad SQL rejects, and, when the driver has them, a transaction commits, rolls back, and keeps other statements
  out, a batch reports each statement, gives its rows, and changes nothing when one fails, and `dialect` is a name.
- `fileStoreConformance(make)`: string, byte, buffer and stream bodies, size, type, etag, `text()`, `json()`, a `put`
  that replaces, `null` for a file that isn't there, `delete`, `list` by prefix, sorted, and files that are whole
  while others write them.

Each check uses keys and tables of its own and removes what it wrote. On the Rust side,
`fyrqo::data::conformance::{kv_store, database, file_store}` run the checks of the same names on a trait object
and return the ones that failed.

## Files

`ctx.files` stores files by key: R2 on Cloudflare Workers, a folder on servers.

<!-- TypeScript runtime only: a file's body is text on the Rust one -->
```ts title="src/routes/api/avatar/[user]/+server.ts"
import type { RequestContext } from 'fyrqo/server'

// The types this endpoint takes and sends. SVG is not one of them: opened on its own, it can run scripts.
const PICTURES = ['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']

export async function PUT(ctx: RequestContext) {
  // `locals.user` comes from your sign-in hook. People change their own picture only.
  if (ctx.locals.user?.id !== ctx.params.user) return new Response('Forbidden', { status: 403 })
  const type = ctx.request.headers.get('content-type') ?? ''
  if (!PICTURES.includes(type)) return new Response('Not a picture', { status: 415 })
  await ctx.files.put(`avatars/${ctx.params.user}`, ctx.request.body ?? '', { type })
  return new Response(null, { status: 204 })
}

export async function GET(ctx: RequestContext) {
  const file = await ctx.files.get(`avatars/${ctx.params.user}`)
  if (!file?.type || !PICTURES.includes(file.type)) return new Response('Not found', { status: 404 })
  return new Response(file.body, {
    headers: { 'content-type': file.type, 'x-content-type-options': 'nosniff', etag: file.etag },
  })
}
```

- `ctx.locals.user` is what your sign-in puts there. [Declare its type](/docs/sessions#guards) once in the app.
- `get(key)` returns `{ body, size, type?, etag, text(), json() }` or `null`; `put(key, body, { type })` takes a string, bytes or a stream; `delete(key)`; `list(prefix)` returns the keys, sorted.
- Keys are paths like `avatars/ann.png`; `..` and absolute paths are refused.
- A file is replaced as a whole: a reader gets the old one or the new one, and a `put` that fails (the body breaks off, the disk is full) changes nothing. Of several `put`s at once, one stays, with its type.

| Driver | Where |
| --- | --- |
| `r2` | Cloudflare Workers (`binding`). Streams are read into memory before upload (R2 needs the length): for very large uploads, use the R2 binding directly through `ctx.platform.env` |
| `fs` | Bun, Node, Deno, the Rust server (`path`, default `.data/files`) |

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: { files: { driver: 'r2', binding: 'FILES' } },
})
```

`ctx.files` is off unless configured. On the Rust runtime bodies are text: `put(key, string, { type })`, `(await ctx.files.get(key))?.text()` or `.json()`, `delete` and `list` compile; reading `body` as a stream doesn't.

### Files from visitors

A browser runs a page it gets from your address as part of your site, with the reader's session, whoever uploaded it.
So check who writes, take only types from a list, and send a file with that type and
`X-Content-Type-Options: nosniff`, as the endpoint above does. With `nosniff` the browser keeps to the type you send
and does not guess another one from the bytes. [`file()`](/docs/openapi#download-ranges) sends it for you. To serve
any other type of file, pick one of these:

- **A download:** `Content-Disposition: attachment`. The browser saves the file and does not open it. To give it the
  name that the visitor chose, in any script: `` `attachment; filename*=UTF-8''${encodeURIComponent(name)}` ``.
- **A page without rights:** `Content-Security-Policy: sandbox`. The browser shows the file, runs no script in it and
  keeps it apart from your site.
- **Another origin:** a domain of its own for files, where your app sets no cookies.

## Bindings on Cloudflare

On Workers, `ctx.platform.env` holds every binding of your `wrangler.jsonc`. Portable code (compiled to Rust) may use the common calls directly; `fyrqo sync` records the bindings in `.fyrqo/cloudflare/bindings.json` so the compiler knows what each name is:

| TS | Notes |
| --- | --- |
| `ctx.platform.env.NAME` for a var or secret | a string (an environment variable off Workers), or the data of a JSON var |
| `await env.KV.get(k)` / `get(k, 'json')` / `put(k, v, { expirationTtl })` / `delete(k)` | string values, like Workers KV (not `ctx.kv`'s JSON); a missing key is `null` |
| `await env.DB.prepare(sql).bind(...).all()` / `.first()` / `.run()` | D1: `all()` and `run()` give `results`, `success` and `meta`, `first()` a row or `null`. Bind strings, numbers, booleans or `null` |
| `(await env.FILES.get(k))?.text()` / `.json()`, `put(k, string, { httpMetadata: { contentType } })`, `delete(k)`, `head(k)` | R2, text bodies. `head(k)` and `put()` give `key`, `version`, `size`, `etag`, `httpEtag`, `httpMetadata` and `customMetadata`; `head(k)` of a missing object is `null` |
| `await env.JOBS.send(body)` / `sendBatch([{ body }])` | queues, JSON bodies |

Anything else (Workers AI, Durable Object stubs, services, `KV.list()`, R2 streams…) is a build error that says so: call it from a `rust:` function with the typed `Bindings` ([Rust backend](/docs/rust-backend)), or keep that route on the TS runtime. On the Rust server, where there are no bindings, these calls fail with "binding KV: not available on this host", as `env.KV` would be undefined on the TS runtime.
