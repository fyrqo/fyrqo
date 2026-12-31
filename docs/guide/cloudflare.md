---
title: Cloudflare
description: Deploy to Cloudflare Workers from your own wrangler.jsonc, with typed bindings, local bindings in dev, queues, crons, Durable Objects, channels on Durable Objects, R2 and a shared response cache, on both runtimes.
section: Deploy
order: 8
---

# Cloudflare

Fyrqo deploys to Cloudflare Workers (with static assets) on either runtime. You keep a normal `wrangler.jsonc`; Fyrqo builds the Worker, types your bindings, runs them locally in dev, and puts channels, files and the response cache on Cloudflare's own services.

## Setup

The adapter is part of `fyrqo` (`fyrqo/adapters/cloudflare`). Wrangler and the Workers types are Cloudflare's tools, so they are your app's dev dependencies, not Fyrqo's:

```bash
bun add -d wrangler @cloudflare/workers-types
```

The build works without them; `fyrqo sync` needs them to type your bindings and `fyrqo dev` to run them locally, and both print this command when they are missing. A new app gets them from the starter, and `fyrqo add cloudflare` runs the same command for an existing one:

```bash
bun create fyrqo my-app --adapter cloudflare   # a new app
fyrqo add cloudflare                           # an existing one
```

Besides installing the two packages, `fyrqo add cloudflare` writes a `wrangler.jsonc` if the app has no Wrangler config, and sets the adapter in `fyrqo.config.ts`:

```ts title="fyrqo.config.ts"
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: cloudflareAdapter() })
```

Then:

```bash
fyrqo build && wrangler deploy
```

## Your `wrangler.jsonc`

Keep your Wrangler config (`wrangler.json`, `wrangler.jsonc` or `wrangler.toml`) at the project root, with your bindings, vars, routes and crons:

```jsonc title="wrangler.jsonc"
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-app",
  "kv_namespaces": [{ "binding": "KV", "id": "…" }],
  "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "…" }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "files" }],
  "queues": { "producers": [{ "binding": "JOBS", "queue": "jobs" }], "consumers": [{ "queue": "jobs" }] },
  "durable_objects": { "bindings": [{ "name": "COUNTER", "class_name": "Counter" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }],
  "ratelimits": [{ "name": "LOGINS", "namespace_id": "1", "simple": { "limit": 5, "period": 60 } }],
  "triggers": { "crons": ["0 3 * * *"] }
}
```

`fyrqo build` writes `dist/cloudflare/wrangler.json` (your config plus what Fyrqo owns), `dist/cloudflare/worker/` and `dist/cloudflare/assets/`, and a `.wrangler/deploy/config.json` that points Wrangler at it, so `wrangler deploy` and `wrangler dev` need no flags. Wrangler isn't needed to build. Static files are served before the Worker runs, as on every other host.

| Key | Who sets it |
| --- | --- |
| `main`, `assets.directory`, `assets.not_found_handling` (`none`: a miss renders `+404`) | Fyrqo. Setting them yourself is a build error |
| `compatibility_date` | The newer of yours and the date Fyrqo is tested at (an older one is raised, with a note) |
| `compatibility_flags` | Yours, plus `nodejs_compat` ([Node's modules](#nodes-modules-and-npm-packages)) |
| `assets.binding`, `assets.run_worker_first`, `assets.html_handling` | You, else Fyrqo (`ASSETS`, `false`, `drop-trailing-slash`, or `force-trailing-slash` with `app.trailingSlash: 'always'`) |
| `FYRQO_CHANNELS` and its migration | Fyrqo, when the app has channels (see [Channels](#channels-on-durable-objects)) |
| Everything else (bindings, `vars`, `routes`, `triggers`, …) | You, passed through |

## Typed bindings

`fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your config and write `.fyrqo/types/cloudflare.d.ts`, so `platform` is typed everywhere: loaders, actions, endpoints, hooks and channel handlers (`conn.platform`). No casts.

```ts
export const loader = async (ctx: RequestContext) => {
  const posts = await ctx.platform.env.DB.prepare('select * from posts').all() // D1Database
  await ctx.platform.env.KV.put('seen', Date.now().toString()) // KVNamespace
  return posts.results
}
```

Without wrangler installed, `platform.env` is a plain record and sync prints one line saying how to fix it.

`waitUntil` is for work that goes on after the answer. The request itself runs to its end also when its visitor leaves, for up to 30 seconds.

## Dev

`fyrqo dev` starts your KV, D1, R2, queues, vars and `.dev.vars` secrets locally with Wrangler's `getPlatformProxy()`, the same simulators `wrangler dev` uses. Data is kept in `.wrangler/state`, so `wrangler d1 migrations apply --local` and `fyrqo dev` see the same database. The bindings survive rebuilds and restart when `wrangler.jsonc` changes.

To run the built Worker itself, `fyrqo build && wrangler dev`.

## Node's modules and npm packages

Server code and the packages it uses can import Node's modules (`node:crypto`, `node:net`, `node:fs`…). The Worker gets
the ones Workers has: the build leaves these imports as they are. [Cloudflare's list](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
says what works there. A package with an entry for Workers (`workerd` or `worker` in the `exports` of its `package.json`)
gives that one.

Cloudflare's own modules (`cloudflare:sockets`, `cloudflare:workers`) can be imported in routes too. They only exist in the
Worker. In `fyrqo dev`, and while the build renders pages, they are empty, so take your bindings from `ctx.platform.env`.

## Queues, crons and Durable Objects: `src/worker.ts`

[Jobs and schedules](/docs/jobs#cloudflare-workers) (`src/jobs`) need none of this: the build adds their cron trigger, and with `jobs.driver: 'cloudflare-queues'` their queue's producer and consumer, next to yours. `src/worker.ts` is for the Worker's own handlers.

Fyrqo owns the Worker's `fetch`; everything else goes in an optional `src/worker.ts`, as named exports. Classes (Durable Objects, Workflows, entrypoints) are exported from the Worker by name, and `queue`, `scheduled`, `email` and `tail` join its default export. `platformContext(env, ctx)` from `fyrqo/cloudflare` gives that code the same `ctx.kv` and `ctx.db` your loaders get. The file can live elsewhere: `cloudflareAdapter({ worker: 'cf/entry.ts' })` (relative to `srcDir`). Browser code can't import it: the build fails if an island does.

```ts title="src/worker.ts"
import type { ExecutionContext, MessageBatch, ScheduledController } from '@cloudflare/workers-types'
import { DurableObject } from 'cloudflare:workers'
import { platformContext } from 'fyrqo/cloudflare'

export class Counter extends DurableObject<Env> {
  async add(by: number): Promise<number> {
    const n = ((await this.ctx.storage.get<number>('n')) ?? 0) + by
    await this.ctx.storage.put('n', n)
    return n
  }
}

export async function queue(batch: MessageBatch<{ id: string }>, env: Env, ctx: ExecutionContext) {
  const { kv } = platformContext(env, ctx)
  for (const m of batch.messages) await kv.set(`job:${m.body.id}`, 'done')
}

export async function scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
  await platformContext(env, ctx).kv.set('last-cron', event.cron)
}
```

The build checks the file against your config: a Durable Object or Workflow binding without `script_name` must name a class `src/worker.ts` exports, `triggers.crons` needs `scheduled`, and `queues.consumers` needs `queue`. A `default` or `fetch` export is an error (request middleware goes in `src/hooks.ts`), and so is `export *`. With `src/worker.ts`, typegen reads it too, so `platform.env.COUNTER.get(id)` returns a stub typed with `add()`. Islands can't import it: it runs only in the Worker. It needs the Workers target (Pages Functions run only `fetch`).

In `fyrqo dev`, `src/worker.ts` runs in its own local Worker under `wrangler dev`, which needs [Node.js](https://nodejs.org) on your `PATH` (Wrangler's dev server doesn't run under Bun). Your loaders reach its Durable Objects and Workflows through the usual bindings, messages your app sends reach its `queue`, and both share `.wrangler/state`. Crons don't fire on their own in dev: run one with `curl -X POST 'localhost:3977/_fyrqo/dev/scheduled?cron=0+3+*+*+*'`. Without Node, dev says so once and runs without them.

## Channels on Durable Objects

[Channels](/docs/realtime) run on Durable Objects, one per room, with no setup: the build adds the `FYRQO_CHANNELS` binding, the `FyrqoChannels` class and a `fyrqo-channels-v1` migration to the generated config. Sockets use the hibernation API, so a quiet room costs nothing, and `to(room)` and `broadcast` reach members in other isolates. The details, and what `presence` sees across objects, are on [Realtime](/docs/realtime). `cloudflareAdapter({ realtime: 'isolate' })` keeps channels in the isolate that took the request instead, over SSE only.

## Storage and the response cache

`ctx.kv`, `ctx.db` and `ctx.files` take a binding name, and work the same on both runtimes ([Storage](/docs/storage)). Keep the cached copies of routes with `revalidate` in Workers KV, so every isolate shares them ([Rendering](/docs/rendering#where-the-cache-lives)):

```ts title="fyrqo.config.ts"
export default defineConfig({
  adapter: cloudflareAdapter(),
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
    files: { driver: 'r2', binding: 'FILES' },
  },
  plugins: [cache({ store: { driver: 'cloudflare-kv', binding: 'KV' } })], // import { cache } from 'fyrqo/plugins'
})
```

KV has limits, and the response cache keeps within them:

- A key takes one write a second. Each isolate writes a copy no faster, and when another isolate was quicker, its copy is as good.
- The free plan allows 100,000 reads and 1,000 writes a day. Each request for a cached route is a read, and each copy that is stored a write. Past the limit pages are still served: they are rendered for each request, and the log says so once.
- A copy leaves KV once it is too old to be served, or after 30 days when it never is. Each build has its own copies, so those of earlier builds leave the same way.

The copies the build made (`prerender` with `revalidate`) are in the Worker itself, and take no write. A Rust Worker doesn't have them: it renders such a page at the first request. Workers keep no timers between requests, so `revalidate: { every }` is refreshed by requests there (the build says so).

### Exact counts

Workers KV is not made for counting: a key takes one write a second, and other locations see a write up to a minute later. With `data.kv` on `cloudflare-kv` no request fails because KV refuses a count, but three things are not exact. `fyrqo build` and `fyrqo dev` say so when your app uses one of them:

- [`rateLimit`](/docs/sessions#rate-limits): each isolate goes by what it counted itself and by what KV shows of the others. More requests get through than the limit says.
- [`idempotent`](/docs/sessions#idempotency-keys): a repeat that reaches another location within a minute can run again.
- `verifyWebhook()` with `store: ctx.kv`: a delivery can be taken twice in the same way.

A limit alone can use Cloudflare's [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), such as `LOGINS` in the [`wrangler.jsonc` above](#your-wranglerjsonc). It counts in each location and needs no store. On the Rust runtime a [function of your crate](#the-rust-runtime) asks it; on the TypeScript one a hook does:

<!-- TypeScript runtime only: on Rust a function of the crate asks the binding -->
```ts title="src/routes/login/+server.ts"
import { type Before, error, json } from 'fyrqo/server'

const limited: Before = async ({ request, platform }) => {
  const key = request.headers.get('cf-connecting-ip') ?? ''
  const { success } = await platform.env.LOGINS.limit({ key })
  if (!success) throw error(429, 'Too many attempts')
}

export const before = [limited]
export const POST = () => json({ signedIn: true })
```

All three are exact when `ctx.kv` is a store that counts, such as this one over D1, where each change is one statement:

```ts title="src/lib/d1-kv.ts"
// migrations/0001_kv.sql: CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, until INTEGER)
import type { D1Database } from '@cloudflare/workers-types'
import type { DriverInput, KvStore } from 'fyrqo/server'

const LIVE = '(kv.until IS NULL OR kv.until > unixepoch())'
const GET = `SELECT value FROM kv WHERE key = ? AND ${LIVE}`
const SET = 'INSERT OR REPLACE INTO kv VALUES (?, ?, unixepoch() + ?)'
const COUNT = `INSERT INTO kv VALUES (?, '1', unixepoch() + ?) ON CONFLICT (key) DO UPDATE SET
  value = iif(${LIVE}, value + 1, 1), until = iif(${LIVE}, until, excluded.until) RETURNING value`

/** `ctx.kv` in D1. Remove old rows with a job: `DELETE FROM kv WHERE until < unixepoch()`. */
export function d1Kv({ env }: DriverInput): KvStore {
  const db = env.DB as D1Database
  return {
    async get(key) {
      const row = await db.prepare(GET).bind(key).first<{ value: string }>()
      return row ? JSON.parse(row.value) : null
    },
    async set(key, value, options) {
      await db.prepare(SET).bind(key, JSON.stringify(value), options?.ttl ?? null).run()
    },
    async increment(key, { ttl }) {
      const row = await db.prepare(COUNT).bind(key, ttl).first<{ value: string }>()
      return Number(row?.value)
    },
    async delete(key) {
      await db.prepare('DELETE FROM kv WHERE key = ?').bind(key).run()
    },
  }
}
```

In `src/hooks.ts` it takes the place of `data.kv`:

```ts
export const drivers = { kv: d1Kv } satisfies Drivers
```

On the Rust runtime, the store is a type of your crate that implements `increment`, named by a factory ([your own driver](/docs/storage#on-the-rust-runtime)).

## The Rust runtime

With `--runtime rust`, `dist/cloudflare/worker/` holds `index.js` (a small loader) and `index.wasm`: your pages and API compiled to Wasm, with no JavaScript rendering. Deploy it the same way. It needs `wasm-bindgen-cli` at the version the build names.

**Bindings from portable TS.** The common calls on `ctx.platform.env` (vars, secrets, KV, D1, R2 text bodies, queue sends) compile to Rust; anything else is a build error that says so. The table is on [Storage](/docs/storage#bindings-on-cloudflare).

**Bindings from Rust.** A `#[fyrqo::export]` function can take `ctx: &fyrqo::Ctx` first and reach every binding, typed from your config, with `fyrqo_worker::bindings!()` ([Rust backend](/docs/rust-backend)).

**Queues, crons and Durable Objects** come from your server crate, marked with attributes the build finds:

```rust title="server/src/lib.rs"
#[fyrqo::scheduled] // one per app: match on event.cron() inside
pub async fn nightly(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {}

#[derive(serde::Deserialize)]
pub struct Email { to: String }

#[fyrqo::queue("emails")] // one per queue; each keeps its own message type
pub async fn emails(batch: worker::MessageBatch<Email>, env: worker::Env, ctx: worker::Context) -> worker::Result<()> {
    for message in batch.messages()? {
        worker::console_log!("a mail to {}", message.body().to);
    }
    Ok(())
}

#[worker::durable_object] // exported from the Worker by name
pub struct Counter { state: worker::State }

impl worker::DurableObject for Counter {
    fn new(state: worker::State, _env: worker::Env) -> Self {
        Self { state }
    }

    async fn fetch(&self, _request: worker::Request) -> worker::Result<worker::Response> {
        let storage = self.state.storage();
        let count = storage.get::<u32>("count").await?.unwrap_or(0) + 1;
        storage.put("count", count).await?;
        worker::Response::ok(count.to_string())
    }
}
```

The crate needs `worker` (the version in the generated crate, with the `queue` feature for queues) as a `wasm32` dependency, plus `wasm-bindgen` when it defines Durable Objects (workers-rs's macro expects it). Anything workers-rs has no handler for (`email`, `tail`, Workflows) can still go in `src/worker.ts`: the build bundles it next to the Wasm and exports its classes and handlers too, as long as the two don't define the same one. Channels run on the Rust runtime's own `FyrqoChannels` class.

In all of these, `fyrqo::Ctx::detached()` and the `#[fyrqo::export]` functions you call have the Worker's bindings and variables, without a visitor.

**A panic** ends its own request with a 500 and goes to the log. Other requests that run in the same isolate go on.

## Environments

`fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV=staging`, or `cloudflareAdapter({ env: 'staging' })`) flattens `env.staging` the way Wrangler does: bindings and `vars` come from the environment only, keys like `compatibility_date` and `routes` are inherited, and the Worker is named `<name>-staging`. Deploy it with `wrangler deploy` as usual.

## Several services

With [`services`](/docs/services), every service is a Worker of its own. It is called `<name>-<service>`, after the `name` in your `wrangler.jsonc` (without one, your package's name). The build prints the command that deploys each one:

```bash
fyrqo build --all
wrangler deploy -c dist/web/cloudflare/wrangler.json   # the Worker shop-web
wrangler deploy -c dist/api/cloudflare/wrangler.json   # the Worker shop-api
```

Other Wrangler commands take the same `-c`, such as `wrangler secret put` and `wrangler tail`: each Worker has its own secrets. `wrangler dev` does too. Add `--persist-to .wrangler/state` there to use the local data of `fyrqo dev`.

All services read the same `wrangler.jsonc`, so they get the same bindings and `vars`. A domain, a route and the consumer of a queue belong to one Worker. When the shared part has one, a build of two services stops. Give the service an environment of its own:

```ts title="fyrqo.config.ts"
export default defineConfig({
  adapter: cloudflareAdapter(),
  services: {
    web: { routes: { exclude: ['/api'] }, adapter: cloudflareAdapter({ env: 'web' }) },
    api: { routes: { include: ['/api'] }, adapter: cloudflareAdapter({ env: 'api' }) },
  },
})
```

```jsonc title="wrangler.jsonc"
{
  "name": "shop",
  "env": {
    "web": { "routes": [{ "pattern": "shop.example", "custom_domain": true }] },
    "api": { "routes": [{ "pattern": "api.shop.example", "custom_domain": true }], "vars": { "MODE": "live" } }
  }
}
```

A service whose own adapter picks an environment or a file (`cloudflareAdapter({ config: 'web/wrangler.jsonc' })`) is called as that says: `shop-web` here, or the `name` the environment has. With a `wrangler.jsonc` in a folder of its own, a plain `wrangler deploy` in that folder is enough.

### Workers Builds

Cloudflare can build from your repository. Its image starts with Bun 1.4.4, and Fyrqo needs 1.4.5 or newer: set the build variable `BUN_VERSION` to `1.5.0`, or name it in `package.json` with `"packageManager": "bun@1.5.0"`. Cloudflare Pages has the same Bun and reads `BUN_VERSION` alone.

One Worker there builds one service: set the build command to `fyrqo build web`, and leave the deploy command as it is.

## Options

| Option | What it does |
| --- | --- |
| `target` | `'workers'` (default) or `'pages'` |
| `dir` | Output folder under `dist`. Default `cloudflare` |
| `config` | Your Wrangler config. Default: `wrangler.json`, `wrangler.jsonc`, then `wrangler.toml` |
| `env` | Wrangler environment. Default `$CLOUDFLARE_ENV` |
| `runWorkerFirst` | `false` (default: files first), `'routes'` (every route, in every language, runs the Worker first, so hooks see it; files no route answers stay with Cloudflare), `true`, or Cloudflare patterns |
| `realtime` | `'durable-object'` (default) or `'isolate'` (channels over SSE only) |
| `worker` | The Worker module (queues, crons, Durable Objects), relative to `srcDir`. Default `worker.ts` |
| `maxGzip` | Rust Workers: the gzip size in bytes over which the build warns. Default 3 MiB, the free plan's limit; paid plans allow 10 MiB (`10 * 1024 * 1024`) |
| `dev.persist` | Keep local data in `.wrangler/state` (default), in another folder, or `false` for memory only |

**Files with a dot.** A name in `public/` that begins with a dot (`.env`, `.git/`) is not uploaded, as Fyrqo's own servers do not serve it. `/.well-known/` is, and `server.static.dotfiles: true` uploads them all.

**Pages.** `cloudflareAdapter({ target: 'pages' })` writes one folder with `_worker.js` (advanced mode), `_routes.json` (static files skip the worker) and the files, plus a `wrangler.json` with `pages_build_output_dir`: deploy with `wrangler pages deploy`. Pages runs only `fetch`, so it has no `src/worker.ts` and keeps channels in the isolate, over SSE only. An exclusion in `_routes.json` wins over the worker, so a folder of files is excluded as a whole (`/images/*`) only when no route can match a URL inside it, in any language; a folder shared with routes (`public/blog/cover.png` beside `/blog/[slug]`, or a nested `assetsPrefix` such as `/brand/assets/` beside `/brand/profile`) has its files listed one by one. Cloudflare allows 100 rules: a shared folder with more files than fit stays excluded as a whole, and the build prints a warning naming it.

## Migrating from an older Fyrqo

Builds before this page wrote `dist/cloudflare/_worker.js` for a hand-written config. To move:

1. Keep one `wrangler.jsonc` at the root with your bindings, and delete `main`, `assets.directory` and `pages_build_output_dir` from it: Fyrqo writes them. `fyrqo add cloudflare` lists the ones to remove.
2. `bun add -d wrangler @cloudflare/workers-types`, run `fyrqo sync`, and replace casts such as `platform as { env: { DB: D1Database } }` with `ctx.platform.env.DB`.
3. Deploy with `fyrqo build && wrangler deploy`, or keep `target: 'pages'` and `wrangler pages deploy`.
4. Channels need nothing: rooms now span isolates. `realtime: 'isolate'` keeps rooms in one isolate as before, over SSE only.
5. Scripts that ran `wrangler pages dev dist/cloudflare --kv KV --d1 DB` run `wrangler dev` instead: the bindings come from your config.
