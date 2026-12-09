---
title: Deployment
description: One web-standard handler, many hosts. Pick an adapter for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda or any static host.
section: Deploy
order: 1
---

# Deployment

A Fyrqo app compiles to one function, `(Request) => Promise<Response>`, plus a folder of static files. Adapters wrap that function for each host.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'

export default defineConfig({ adapter: cloudflareAdapter() })
```

| Adapter | Package | Output | Run / deploy |
| --- | --- | --- | --- |
| Bun *(default)* | `@fyrqo/adapter-bun` | `dist/index.js` | `bun dist/index.js` |
| Node | `@fyrqo/adapter-node` | `dist/node/` | `node dist/node/index.js` |
| Deno | `@fyrqo/adapter-deno` | `dist/deno/` | `deno run -A dist/deno/server.js` |
| Static | `@fyrqo/adapter-static` | `dist/static/` | any static host, GitHub Pages, S3 |
| Cloudflare | `@fyrqo/adapter-cloudflare` | `dist/cloudflare/` | `wrangler deploy` |
| Vercel | `@fyrqo/adapter-vercel` | `.vercel/output/` | `vercel deploy --prebuilt` |
| Netlify | `@fyrqo/adapter-netlify` | `.netlify/functions-internal/` | `netlify deploy` |
| AWS Lambda | `@fyrqo/adapter-aws-lambda` | `dist/lambda/` | zip, then deploy behind a Function URL or API Gateway |
| Rust *(Rust runtime)* | `@fyrqo/adapter-rust` | `dist/server/app` + `Dockerfile` | `./dist/server/app --port 8080` |
| Tauri | `@fyrqo/target-tauri` | `dist/tauri/` | `bunx @tauri-apps/cli build` ([Apps](/docs/apps)) |

With `backend: { runtime: 'rust' }` the same app is compiled to native Rust: see [Runtimes](/docs/runtimes).

## Static

```ts
import { staticAdapter } from '@fyrqo/adapter-static'
export default defineConfig({ adapter: staticAdapter() })
```

Every page and static `GET` endpoint is prerendered. Dynamic routes need `entries()`:

```ts title="src/routes/blog/[slug]/+page.tsx"
export const entries = () => posts.map((p) => ({ slug: p.slug }))
```

`/about` is written to `about.html`, which hosts serve at `/about`, along with a `404.html` and a `_headers` file. **This site is deployed this way.**

The `_headers` file holds long-lived caching for the hashed build files, then the `security` and `headers` rules of
your config: see [Headers & security](/docs/security). A `_headers` file of your own in `public/` is kept, after
them.

## Cloudflare Workers / Pages

Keep your own `wrangler.jsonc` (or `wrangler.json`, `wrangler.toml`) at the project root, with your bindings, vars and routes. Fyrqo fills in the rest at build time:

```jsonc title="wrangler.jsonc"
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-app",
  "kv_namespaces": [{ "binding": "KV", "id": "…" }],
  "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "…" }]
}
```

```bash
bun add -d wrangler @cloudflare/workers-types
fyrqo build && wrangler deploy
```

`fyrqo build` writes `dist/cloudflare/wrangler.json` (your config plus `main`, `assets` and the compatibility settings), `dist/cloudflare/worker/` and `dist/cloudflare/assets/`, and a `.wrangler/deploy/config.json` that points Wrangler at it, so `wrangler deploy` and `wrangler dev` need no flags. Static files are served before the Worker runs, as on every other host.

| Key | Who sets it |
| --- | --- |
| `main`, `assets.directory`, `assets.not_found_handling` (`none`: a miss renders `+404`) | Fyrqo. Setting them yourself is a build error |
| `compatibility_date` | The newer of yours and the date Fyrqo is tested at (an older one is raised, with a note) |
| `compatibility_flags` | Yours, plus `nodejs_compat` (streaming uses `AsyncLocalStorage`) |
| `assets.binding`, `assets.run_worker_first`, `assets.html_handling` | You, else Fyrqo (`ASSETS`, `false`, `drop-trailing-slash`) |
| Everything else (bindings, `vars`, `routes`, `triggers`, …) | You, passed through |

**Environments.** `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV=staging`, or `cloudflareAdapter({ env: 'staging' })`) flattens `env.staging` the way Wrangler does: bindings and `vars` come from the environment only, keys like `compatibility_date` and `routes` are inherited, and the Worker is named `<name>-staging`.

**Typed bindings.** `fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your config and write `.fyrqo/types/cloudflare.d.ts`, so `platform` is typed everywhere: loaders, actions, endpoints, hooks and channel handlers (`conn.platform`).

```ts
export const loader = async ({ platform }: RequestContext) => {
  const posts = await platform.env.DB.prepare('select * from posts').all() // D1Database
  platform.ctx.waitUntil(platform.env.KV.put('seen', Date.now().toString()))
  return posts.results
}
```

Without wrangler installed, `platform.env` is a plain record and sync prints one line saying how to fix it.

**Local bindings in dev.** `fyrqo dev` starts your KV, D1, R2, queues, vars and `.dev.vars` secrets locally with Wrangler's `getPlatformProxy()`, the same simulators `wrangler dev` uses. Data is kept in `.wrangler/state`, so `wrangler d1 migrations apply --local` and `fyrqo dev` see the same database. The bindings survive rebuilds and restart when `wrangler.jsonc` changes.

**Queues, crons, Durable Objects: `src/worker.ts`.** Fyrqo owns the Worker's `fetch`; everything else goes in an optional `src/worker.ts`, as named exports. Classes (Durable Objects, Workflows, entrypoints) are exported from the Worker by name, and `queue`, `scheduled`, `email` and `tail` join its default export. `platformContext(env, ctx)` from `fyrqo/cloudflare` gives that code the same `ctx.kv` and `ctx.db` your loaders get.

```ts title="src/worker.ts"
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
```

The build checks the file against your config: a Durable Object or Workflow binding without `script_name` must name a class `src/worker.ts` exports, `triggers.crons` needs `scheduled`, and `queues.consumers` needs `queue`. A `default` or `fetch` export is an error (request middleware goes in `src/hooks.ts`), and so is `export *`. With `src/worker.ts`, typegen reads it too, so `platform.env.COUNTER.get(id)` returns a stub typed with `add()`. Islands can't import it: it runs only in the Worker. It needs the Workers target (Pages Functions run only `fetch`).

In `fyrqo dev`, `src/worker.ts` runs in its own local Worker under `wrangler dev`, which needs [Node.js](https://nodejs.org) on your `PATH` (Wrangler's dev server doesn't run under Bun). Your loaders reach its Durable Objects and Workflows through the usual bindings, messages your app sends reach its `queue`, and both share `.wrangler/state`. Crons don't fire on their own in dev: run one with `curl -X POST 'localhost:3000/_fyrqo/dev/scheduled?cron=0+3+*+*+*'`. Without Node, dev says so once and runs without them.

| Option | |
| --- | --- |
| `target` | `'workers'` (default) or `'pages'` |
| `dir` | Output folder under `dist`. Default `cloudflare` |
| `config` | Your Wrangler config. Default: `wrangler.json`, `wrangler.jsonc`, then `wrangler.toml` |
| `env` | Wrangler environment. Default `$CLOUDFLARE_ENV` |
| `runWorkerFirst` | `false` (default: files first), `'routes'` (every route runs the Worker first, so hooks see it), `true`, or Cloudflare patterns |
| `dev.persist` | Keep local data in `.wrangler/state` (default), in another folder, or `false` for memory only |

**Pages.** `cloudflareAdapter({ target: 'pages' })` writes one folder with `_worker.js` (advanced mode), `_routes.json` (static files skip the worker) and the files, plus a `wrangler.json` with `pages_build_output_dir`: deploy with `wrangler pages deploy`.

### The Rust runtime on Cloudflare

With `--runtime rust`, `dist/cloudflare/worker/` holds `index.js` (a small loader) and `index.wasm`: your pages and API compiled to Wasm, with no JavaScript rendering (`_worker.js/` with `target: 'pages'`). Deploy it the same way. It needs `wasm-bindgen-cli` at the version the build names. `ctx.kv` and `ctx.db` can use Workers KV and D1 on either runtime ([Storage](/docs/storage)).

The Worker's other entries come from your server crate, marked with attributes the build finds:

```rust title="server/src/lib.rs"
#[fyrqo::scheduled] // one per app: match on event.cron() inside
pub async fn nightly(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {}

#[fyrqo::queue("emails")] // one per queue; each keeps its own message type
pub async fn emails(batch: worker::MessageBatch<Email>, env: worker::Env, ctx: worker::Context) -> worker::Result<()> {
    Ok(())
}

#[worker::durable_object] // exported from the Worker by name
pub struct Counter { state: worker::State }
```

The crate needs `worker` (the version in the generated crate, with the `queue` feature for queues) as a `wasm32` dependency, plus `wasm-bindgen` when it defines Durable Objects (workers-rs's macro expects it). Anything workers-rs has no handler for (`email`, `tail`, Workflows) can still go in `src/worker.ts`: the build bundles it next to the Wasm and exports its classes and handlers too, as long as the two don't define the same one.

## Vercel

Writes the [Build Output API v3](https://vercel.com/docs/build-output-api/v3) to `.vercel/output`. Rendering runs as an Edge Function, and static files come from Vercel's CDN. Choose regions with `vercelAdapter({ regions: ['fra1'] })`.

## Netlify

Writes a Netlify Functions v2 function and prints the `publish` directory to put in `netlify.toml`.

## Your own host

The server entry exports `handler`. Wrap it in anything that speaks `Request` and `Response`:

```ts
import { handler } from './dist/server/entry.js'
Bun.serve({ fetch: handler })
// Deno.serve(handler) · export default { fetch: handler } · …
```
