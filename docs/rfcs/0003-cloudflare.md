# RFC 0003: First-class Cloudflare (wrangler config, typed bindings, local bindings in dev, Durable Objects)

- Start date: 2026-12-09
- Author(s): axxra
- Status: accepted
- Tracking issue: —

## Summary

The app keeps a standard `wrangler.jsonc` (the user's decision) and Fyrqo stops asking people to copy paths
out of a log line. Concretely:

1. `fyrqo build` writes `dist/cloudflare/wrangler.json`: the app's own config, flattened for one environment,
   merged with what Fyrqo owns (`main`, `assets`, `compatibility_date`, `nodejs_compat`). It also writes
   `.wrangler/deploy/config.json`, so plain `wrangler deploy` from the project root deploys the build. Workers with
   static assets become the default; Pages stays available as `target: 'pages'`.
2. `fyrqo sync` runs Cloudflare's own `wrangler types` and declaration-merges the result into a new, empty
   `Platform` interface in `@fyrqo/router`, so `ctx.platform.env.DB` is typed in loaders, actions, endpoints, hooks
   and realtime handlers.
3. `fyrqo dev` gives loaders real local bindings through wrangler's `getPlatformProxy()`, kept alive across rebuilds.
4. An optional `src/worker.ts` adds queue, scheduled, email and tail handlers and Durable Object / Workflow classes
   next to Fyrqo's `fetch`.
5. Realtime channels run in a Durable Object with WebSocket hibernation, so rooms span every isolate.
6. Rust gets the same: `platform.cloudflare()` for the raw `worker::Env`, a generated typed `bindings.rs`, generated
   queue/scheduled/Durable Object entries, and a portable mapping of `platform.env.X` for KV, D1, R2 and Queues.
7. `@fyrqo/data` gains an R2 file store and a KV-backed ISR cache that both runtimes read from the same options.

## Motivation

What an app on Cloudflare has to do by hand today, from the code:

- **No deploy config.** `packages/adapters/cloudflare/src/index.ts:43-69` copies the client, bundles
  `_worker.js`, and writes `_headers`, `.assetsignore` and `_routes.json`, then only *logs* the Workers config to
  write (`index.ts:66-68`: `main = "<dir>/_worker.js"`, `[assets] directory = "<dir>"`). Nothing sets
  `compatibility_date` or `nodejs_compat`, although streaming islands need `AsyncLocalStorage`
  (`packages/server/src/runtime.ts:183-192`, documented in `docs/guide/streaming.md:71`). The output directory name
  and the 90-rule cap are hardcoded (`index.ts:44`, `index.ts:46`), against the "defaults only in
  `defaults.ts`" rule.
- **Untyped bindings.** `RequestContext.platform` is `unknown` (`packages/router/src/types.ts:11-12`), so the docs
  tell people to cast (`docs/guide/deployment.md:57-62`: `platform as { env: { DB: D1Database } }`). The server only
  sniffs `platform.env` for its own needs (`packages/server/src/handler.ts:762`, `:487-488`; `cache.ts:85-96`).
- **No bindings in dev.** The dev server passes `{ upgradeWebSocket }` and nothing else
  (`packages/cli/src/dev.ts:140`), so any loader that touches `platform.env` only works after a deploy, and the
  `cloudflare-kv`/`d1` drivers of `ctx.kv`/`ctx.db` (`packages/data/src/index.ts:56`, `:80`) fail in dev with
  "no binding named … (check wrangler.toml)" (`data/src/index.ts:51`).
- **Only `fetch`.** The JS worker exports one `fetch` (`index.ts:16-23`); the Rust worker crate exports one
  `#[worker::event(fetch)]` (`packages/cli/src/rust.ts:312-319`) and its JS shim only forwards `fetch`
  (`rust.ts:325-339`). Queues, cron triggers, email, Durable Objects and Workflows need a second Worker.
- **Rooms per isolate.** On Workers the TS runtime upgrades with `WebSocketPair` (`packages/realtime/src/server.ts:278-296`)
  but keeps rooms in an in-memory `hubs` map (`server.ts:195`), so two visitors on two isolates never see each
  other. The Rust worker has no WebSocket at all (`docs/guide/realtime.md:55-56`; `Platform::can_upgrade` defaults to
  `false`, `crates/fyrqo/src/platform.rs:19-22`, and `WorkerPlatform` does not override it,
  `crates/fyrqo-worker/src/lib.rs:51-67`).
- **Rust sees env vars only.** The `Platform` trait has `env(name) -> Option<String>` plus timing hooks
  (`platform.rs:6-23`); `WorkerPlatform::env` reads vars and secrets (`fyrqo-worker/src/lib.rs:52-54`). KV and D1 are
  reachable only through `ctx.kv`/`ctx.db` (`fyrqo-worker/src/lib.rs:88-120`); R2, Queues, AI, services and
  Durable Objects are not reachable from Rust at all. The `worker` crate version and features are hardcoded in the
  generator (`rust.ts:292`: `worker = { version = "0.9", features = ["http", "d1"] }`).
- **ISR is per isolate.** The default `CacheStore` is in memory (`packages/server/src/cache.ts:30`), which on Workers
  means a cache per isolate; `docs/guide/roadmap.md:43` lists "Shared ISR caches out of the box (Cloudflare KV…)".

Doing nothing keeps Cloudflare as "works if you know the incantations", which is the opposite of the framework's
promise and of how competing frameworks ship it.

## Detailed design

### 1. The app's `wrangler.jsonc` and the generated `dist/cloudflare/wrangler.json`

The app owns a normal Wrangler config at the project root, found in this order (Wrangler's own precedence,
`findWranglerConfig` in wrangler 4.171.1): `wrangler.json`, `wrangler.jsonc`, `wrangler.toml`
(`CLOUDFLARE_CONFIG_FILES`). Cloudflare recommends JSONC for new
projects ([configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)), so the starter and
`fyrqo add cloudflare` write `wrangler.jsonc`:

```jsonc
// wrangler.jsonc — yours. Fyrqo fills in main, assets and compatibility settings at build time.
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-app",
  "kv_namespaces": [{ "binding": "KV", "id": "…" }],
  "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "…" }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "files" }],
  "queues": { "producers": [{ "binding": "JOBS", "queue": "jobs" }], "consumers": [{ "queue": "jobs" }] },
  "triggers": { "crons": ["0 3 * * *"] },
  "vars": { "FYRQO_MODE": "app" }
}
```

`fyrqo build` with `cloudflareAdapter()` writes, for `target: 'workers'` (the default):

```
dist/cloudflare/
├─ wrangler.json        # generated: the app's config + what Fyrqo owns, for one environment
├─ worker/index.js      # TS runtime: the bundled Worker   (Rust runtime: index.js + index_bg.js + index.wasm)
└─ assets/              # the client dir: /_fyrqo/*, public/, prerendered pages, _headers, .assetsignore
.wrangler/deploy/config.json   # { "configPath": "../../dist/cloudflare/wrangler.json" }
```

The redirect file is Wrangler's documented hook for frameworks: Wrangler searches up from the working directory for
`.wrangler/deploy/config.json` and uses `configPath` for `wrangler deploy`, `wrangler dev`, `wrangler versions upload`,
`wrangler versions deploy`, `wrangler pages deploy` and `wrangler pages functions build`
([Generated Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#generated-wrangler-configuration)).
So `fyrqo build && wrangler deploy` and `wrangler dev` (production-like preview of the real bundle) work from the
project root with no flags.

**Ownership and merge rules** (implemented in a pure function `mergeWranglerConfig(app, owned, options)` in
`packages/adapters/cloudflare/src/config.ts`, so it is unit-tested without wrangler):

| Key | Who wins | Value Fyrqo writes |
| --- | --- | --- |
| `main` | Fyrqo (error if the app sets it: the app has no other entry) | `worker/index.js` (relative to the generated file) |
| `assets.directory` | Fyrqo | `assets` |
| `assets.binding` | the app if set, else Fyrqo | `CLOUDFLARE_ASSETS_BINDING` (`"ASSETS"`); the worker uses it for `revalidate` and images (RFC 0005) |
| `assets.run_worker_first` | the app if set, else Fyrqo | from `runWorkerFirst` (below) |
| `assets.not_found_handling` | Fyrqo | `"none"` (`CLOUDFLARE_NOT_FOUND_HANDLING`): a miss must reach the worker, which renders `+404` |
| `assets.html_handling` | the app if set, else Fyrqo | `CLOUDFLARE_HTML_HANDLING` = `"drop-trailing-slash"`, the same policy as the router (`handler.ts:764-766` redirects `/x/` to `/x`; `fileFor` writes `about.html`, `packages/router/src/match.ts:112-116`) |
| `compatibility_date` | the newer of the two | `CLOUDFLARE_COMPATIBILITY_DATE`, bumped with each Fyrqo release; an older app date is raised with a build note, because Fyrqo's output is tested at that date |
| `compatibility_flags` | union | `CLOUDFLARE_COMPATIBILITY_FLAGS` = `["nodejs_compat"]` (for `AsyncLocalStorage`) |
| `name`, bindings, `vars`, `triggers`, `queues`, `durable_objects`, `exports`, `migrations`, `workflows`, `routes`, `observability`, … | the app | passed through unchanged |
| `durable_objects.bindings[]` + `exports` for `FyrqoChannels` | Fyrqo, only when realtime runs on Durable Objects (§6) | see §6 |
| `env` | — | removed: the generated file is flattened for one environment |

Environments: generated configs "should not include environments; a build step should create it for a specific
environment" (same doc). `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV`, the variable Cloudflare's own Vite
plugin reads, or the adapter's `env` option) selects one. Fyrqo parses the file itself (`Bun.JSONC.parse`,
`Bun.TOML.parse`) and flattens the environment with Wrangler's documented inheritance rules, implemented in a small
pure function (`flattenEnv` in `config.ts`, no `unstable_` API, so it works without wrangler installed):
inheritable keys (`compatibility_date`, `routes`, `triggers`, `observability`, … — the list `inheritable()` uses in
wrangler 4.171.1's `normalizeAndValidateEnvironment`) fall back to the top level; top-level-only keys (`keep_vars`,
`dev`, `site`, …) stay; everything else, bindings and `vars` included, comes from the environment alone (unknown keys
too, so a staging Worker never gets production's bindings by accident), with a build note for each top-level one the
environment lacks; the name is `<name>-<env>` unless the environment names itself or `legacy_env` is `false`.
Unit tests pin each rule.

Checks at build time (each a clear error naming the key):

- the app sets `main`, `assets.directory` or `pages_build_output_dir`;
- a `durable_objects.bindings[]` entry without `script_name` names a class that `src/worker.ts` does not export;
- `triggers.crons` is set but `src/worker.ts` has no `scheduled` export (and the same for queue consumers / `queue`);
- `run_worker_first` patterns exceed Cloudflare's 100-entry limit
  ([static assets binding](https://developers.cloudflare.com/workers/static-assets/binding/)).

The two `src/worker.ts` checks land with step 6, which introduces that file.

Paths in the app's config are relative to its file; the generated one lives in `dist/cloudflare`, so the path-valued
keys Wrangler reads on deploy (`tsconfig`, `base_dir`, `d1_databases[].migrations_dir`, Dockerfile paths in
`containers[].image`) are rebased. `.wrangler/deploy/config.json` is written next to the app's config file (Wrangler
only follows a redirect that sits there), which is the project root unless the `config` option points elsewhere.

**`run_worker_first`.** Every other Fyrqo host serves a file before the app runs (dev: `dev.ts:113-128`;
`@fyrqo/serve` and `fyrqo-server` do the same). Workers' default, assets first, is that behaviour, so the default is
`CLOUDFLARE_RUN_WORKER_FIRST = false`. The option also takes `'routes'`, which turns the scanned route patterns into
Worker-first globs (`/blog/[slug]` → `/blog/*`, `/` → `/`, plus `CHANNEL_PREFIX*`), so a route always wins over a
same-named file and hooks see every route request; and `true` / `string[]`, passed through. `'routes'` with more than
100 patterns falls back to `true` with a warning. (Resolved question 1.)

**Pages** stays: `cloudflareAdapter({ target: 'pages' })` keeps today's layout (`_worker.js`, `_routes.json`,
`.assetsignore` in one directory, `index.ts:54-64`) and writes `pages_build_output_dir: "."` plus the merged bindings
into `dist/cloudflare/wrangler.json` (listed in `.assetsignore`, so it is not uploaded as a file), which
`wrangler pages deploy` also honours through the same redirect file.

**Adapter options** (`CloudflareAdapterOptions`, defaults in `defaults.ts`):

```ts
cloudflareAdapter({
  target: 'workers',          // CLOUDFLARE_TARGET; or 'pages'
  dir: 'cloudflare',          // CLOUDFLARE_DIR (was hardcoded at index.ts:44)
  config: undefined,          // path to the app's wrangler file; default: CLOUDFLARE_CONFIG_FILES lookup
  env: undefined,             // Wrangler environment to flatten; default: $CLOUDFLARE_ENV
  runWorkerFirst: false,      // CLOUDFLARE_RUN_WORKER_FIRST; or 'routes' | true | string[]
  realtime: 'durable-object', // CLOUDFLARE_REALTIME; or 'isolate' (today's behaviour)
  isr: undefined,             // { kv: 'ISR_CACHE' }: shared ISR cache (§8)
  dev: { persist: true },     // CLOUDFLARE_DEV_PERSIST: local binding state in .wrangler/state, shared with `wrangler dev`
})
```

### 2. Types: `fyrqo sync` runs `wrangler types`

`@fyrqo/router` gets an empty, augmentable interface, the same pattern `ApiPaths` already uses
(`packages/openapi/src/client.ts:7-9`):

```ts
// packages/router/src/types.ts
/** What the host passes to the handler. Filled in by generated declarations (`.fyrqo/types/*.d.ts`). */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Platform {}

export interface RequestContext<P extends Params = Params> {
  // …
  platform: Platform   // was `unknown` (types.ts:12)
}
```

`HookContext` is `Omit<RequestContext, 'params'>` (`packages/server/src/handler.ts:68-69`), so hooks are typed by the
same change. Realtime handlers get `conn.platform: Platform` (new field on `Conn`, `packages/realtime/src/server.ts:19-39`).
An empty interface reads nothing without a cast, which is no weaker than `unknown`; existing casts keep compiling.

Through a new optional adapter hook, `types(ctx)`, `fyrqo sync` and `fyrqo dev` (at start and when the wrangler file
changes; not `fyrqo build`, which does not type-check) then, when the adapter is Cloudflare:

1. Run `wrangler types .fyrqo/cloudflare/env.d.ts -c <the app's wrangler file> [--env <env>] --include-runtime=false`
   from the config's folder (flags per [the `types` command](https://developers.cloudflare.com/workers/wrangler/commands/workers/#types):
   `--env-interface` defaults to `Env`, `--include-runtime` and `--include-env` default to `true`,
   `--strict-vars` to `true`). Reading the app's own file keeps `.dev.vars` / `secrets` typing and relative paths
   exactly as Wrangler sees them. Step 6 switches to a generated `.fyrqo/cloudflare/wrangler.types.json` whose
   `main` points at `src/worker.ts`, so Wrangler can type Durable Object namespaces and RPC from the real classes.
2. Write `.fyrqo/types/cloudflare.d.ts`, a module that imports the binding types from the importable entry of
   `@cloudflare/workers-types` and holds the body of Wrangler's `Env` interface (only that: not the ambient
   `*.wasm`/`*.txt` modules wrangler adds). The body is copied rather than referenced, because wrangler's file is a
   global script: the names it uses (`KVNamespace`, …) would be unresolved there, while a module's imports are not
   visible to other files. `import("./worker")` paths in it are rebased.

```ts
// Written by fyrqo sync from wrangler.jsonc (wrangler types). Do not edit.
import type {
  D1Database, ExecutionContext, IncomingRequestCfProperties, KVNamespace, /* … */
} from '@cloudflare/workers-types/index.ts'

interface CloudflareEnv {
  KV: KVNamespace;
  DB: D1Database;
  FYRQO_MODE: "app";
}

declare global {
  interface Env extends CloudflareEnv {}            // for src/worker.ts
  namespace Cloudflare { interface Env extends CloudflareEnv {} }   // import { env } from 'cloudflare:workers'
}

declare module '@fyrqo/router' {
  interface Platform {
    env: CloudflareEnv
    ctx: ExecutionContext
    cf: IncomingRequestCfProperties
  }
}
```

Why `--include-runtime=false` plus `@cloudflare/workers-types` instead of Wrangler's runtime types:

- **Fyrqo apps compile islands and server code under one tsconfig with `lib: ["DOM"]`**
  (`packages/create-fyrqo/template/tsconfig.json`). Wrangler's runtime types redeclare `Request`, `Response`,
  `fetch`… as globals, which collide with `lib.dom`. Cloudflare's own guidance is to put the runtime types in
  `compilerOptions.types` *instead of* the DOM lib ([TypeScript](https://developers.cloudflare.com/workers/languages/typescript/)).
  The importable `@cloudflare/workers-types/index.ts` exports the same interfaces as modules without touching globals
  (checked in 5.20261208.1: `export interface KVNamespace`, `export interface ExecutionContext`,
  `export type IncomingRequestCfProperties`, plus `declare module "cloudflare:workers"`).
- **Runtime-type generation does not run under Bun.** Probing wrangler 4.171.1 under Bun:
  `wrangler types --include-runtime=false` works and writes the `Env` interface (including
  `ROOMS: DurableObjectNamespace<import("./worker").Room>`, `Cloudflare.GlobalProps`, and a `NodeJS.ProcessEnv`
  augmentation for vars); the runtime pass starts workerd and fails with "Wrangler does not support the Bun runtime".
  Fyrqo's tooling runs on Bun (ADR 0002).

The binding identifiers to import are the type names the `Env` body mentions (not keys, string literals, comments or
members after a dot) that `@cloudflare/workers-types/index.ts` actually exports, so the import list is exact.

**Wrangler as an optional peer dependency.** (Since 0.8 no peer at all: the app's own dev dependency, RFC 0013's
amendment; the rest of this paragraph holds.) `@fyrqo/adapter-cloudflare` declares
`"peerDependencies": { "wrangler": "^4", "@cloudflare/workers-types": "^5" }` with both marked optional in
`peerDependenciesMeta`; the CLI resolves them from the app root with a dynamic `import()`. `fyrqo add cloudflare`
installs both as devDependencies and writes `wrangler.jsonc`. When wrangler is missing:

- `fyrqo build` still works (§1, without `--cf-env`);
- `fyrqo sync` writes a fallback `cloudflare.d.ts` that types `env` as `Record<string, unknown>` (and `ctx`/`cf` from
  `@cloudflare/workers-types` if that is installed, else `unknown`), and prints once:
  `cloudflare: wrangler is not installed, so platform.env is untyped: bun add -d wrangler @cloudflare/workers-types`
  (the same fallback when only `@cloudflare/workers-types` is missing, since the binding types come from it);
- `fyrqo dev` serves without bindings and says so once, when it starts (the server reads `platform.env` on every
  request, so "on the first request that reaches it" would be every first request).

Typegen is cached (`.fyrqo/cloudflare/types.hash`) by a hash of the app's config, the secret files Wrangler types
from (`.dev.vars`, `.env`, and their `.<env>` variants), the environment and the wrangler and workers-types versions
(step 6 adds `src/worker.ts`), so `sync` on an unchanged project does not spawn wrangler. The written file is compared before writing, like
`packages/cli/src/app-types.ts:16`, so the TS server does not re-check on every rebuild.

### 3. Dev: real local bindings through `getPlatformProxy()`

`dev.ts` gains a `platform` provider chosen by the adapter (a new optional adapter hook, `devPlatform(ctx)`, returning
`{ platform, files, dispose }`). For Cloudflare:

```ts
// packages/adapters/cloudflare/src/dev.ts
const proxy = await getPlatformProxy({ configPath: '<the app's wrangler file>', environment, persist })
// per request (dev.ts:140 today passes only { upgradeWebSocket }):
handler(request, { env: proxy.env, cf: proxy.cf, ctx: devCtx, upgradeWebSocket: bunUpgrader(srv) })
```

The proxy reads the app's own file (with `environment` for `--cf-env`), not a generated copy: Wrangler then finds
`.dev.vars` and relative paths where it always does, and `persist: true` resolves to the same `.wrangler/state` that
`wrangler d1 migrations apply --local` and `wrangler dev` use. A `dev.persist` string is a folder relative to the
config file.

- **API** ([wrangler API](https://developers.cloudflare.com/workers/wrangler/api/#getplatformproxy)): options
  `configPath`, `environment`, `persist` (`true` = Wrangler's own location, so `wrangler d1 migrations apply --local`
  and `fyrqo dev` see the same data), `remoteBindings` (default `true`; only bindings marked `remote` in the config
  go remote). It returns `env`, `cf`, `ctx`, `caches` and `dispose()`. Supported: vars, services, KV, R2, Queues, D1,
  Hyperdrive, Workers AI, Durable Objects. Verified to work under Bun with wrangler 4.171.1 (KV put/get; about 0.7 s
  to start workerd).
- **Lifecycle.** One proxy per dev server, started before the first build (in parallel with it) and kept across
  rebuilds: rebuilds swap only `handler` (`dev.ts:86`), never the proxy. The CLI watches the files the hook returns
  (the wrangler file, or the three candidate names while there is none, so creating one starts bindings); on change it
  runs typegen, starts a new proxy, swaps it in, then calls `dispose()` on the old one, so in-flight requests finish,
  and reloads open pages. A `fyrqo.config` change does the same (the adapter options may have changed). `dispose()`
  also runs, after pending `waitUntil` work, in the SIGINT/SIGTERM cleanup (`dev.ts:36-43`), bounded to 5 s.
  (Miniflare installs its own exit hook, which stops workerd and may exit first, with code 143; the session cleanup
  still runs from the `exit` event.)
- **`ctx`.** The proxy's `ctx.waitUntil` does nothing, which would drop ISR background renders
  (`handler.ts:571`). Dev wraps it with a `waitUntil` that keeps the promise and logs its rejection.
- **`cf`** is the proxy's read-only mock; `caches` is a no-op, as the docs say.
- **Durable Objects, Workflows, queue consumers, crons in dev** (step 7). The proxy "does not run your Worker's code", and DO
  bindings need a `script_name` with the class in another Worker (same page). So when `src/worker.ts` exports classes
  or handlers (or realtime runs on Durable Objects), dev bundles `src/worker.ts` (+ `FyrqoChannels`) with `Bun.build`
  into `.fyrqo/dev/<pid>/platform-worker/` and runs it with `wrangler dev -c …/wrangler.json` in the background;
  the proxy config's DO and Workflow bindings get `script_name` pointing at it, and Wrangler's dev registry connects
  them. That process receives queue batches from the proxy's producers, and `fyrqo dev` adds
  `POST /_fyrqo/dev/scheduled?cron=…` which forwards to its `/__scheduled` test route. It costs one extra workerd and
  only exists when there is something to run. (Wrangler prints an "unsupported runtime" warning under Bun; if
  `wrangler dev` does not run under Bun, the CLI runs it with `node` when present. Resolved question 3: measured, it
does not: Miniflare forwards requests with an undici `dispatcher` that Bun's `fetch()` ignores, so step 7 runs it with
`node`.)
- **Rust runtime in dev** keeps using the TS dev server (dev never runs the Rust build); the bindings above serve
  both.

### 4. `src/worker.ts`: the rest of the Worker

Optional. Fyrqo owns the `fetch` handler; `src/worker.ts` adds everything else as **named exports**:

```ts
// src/worker.ts
import { DurableObject, WorkflowEntrypoint } from 'cloudflare:workers'
import { platformContext } from 'fyrqo/cloudflare'

export class Counter extends DurableObject<Env> { /* … */ }
export class Import extends WorkflowEntrypoint<Env, { url: string }> { /* … */ }

export async function queue(batch: MessageBatch<Job>, env: Env, ctx: ExecutionContext) {
  const { kv, db } = platformContext(env, ctx) // the same ctx.kv / ctx.db drivers as loaders
  for (const m of batch.messages) { /* … */ m.ack() }
}
export async function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {}
export async function email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {}
export async function tail(events: TraceItem[], env: Env, ctx: ExecutionContext) {}
```

The adapter's worker entry becomes:

```js
import { handler } from __SERVER_ENTRY__
import * as user from __USER_WORKER__
export { Counter, Import } from __USER_WORKER__          // classes, listed at build time
export default {
  fetch: (request, env, ctx) => handler(request, { env, ctx, cf: request.cf }),
  queue: user.queue, scheduled: user.scheduled, email: user.email, tail: user.tail, // those present
}
```

The class list comes from parsing `src/worker.ts` with oxc (already the compiler's parser), not from importing it:
Workers treat named exports as entrypoints, so only classes are re-exported by name and the four handler names go on
the default object. Errors: a `default` or `fetch` export (Fyrqo owns `fetch`; use `src/hooks.ts`), a handler export
that is not a function. `platformContext(env, ctx)` (new, `fyrqo/cloudflare` → `@fyrqo/adapter-cloudflare/runtime`)
builds `{ kv, db, platform }` from the app's `data` options with `createData` (`packages/data/src/index.ts:233`), so
background jobs use the same storage as loaders. `src/worker.ts` is server-only: importing it from an island is a
build error, like `rust:` imports (`rustClientGuard`, `packages/cli/src/crates.ts:511`).

### 5. Typed everywhere

With §2, `ctx.platform.env.DB` is `D1Database` in `loader`, `action`, `+server.ts` handlers, `hooks.ts` and channel
handlers (`conn.platform.env`), `ctx.platform.ctx.waitUntil` is typed, and `src/worker.ts` uses the global `Env`
wrangler declares. No generics at call sites.

### 6. Realtime rooms on Durable Objects (hibernation)

With `realtime: 'durable-object'` (default whenever the app has `src/channels/*` and targets Workers):

- Fyrqo adds a binding `FYRQO_CHANNELS` (`CLOUDFLARE_CHANNELS_BINDING`) → class `FyrqoChannels`
  (`CLOUDFLARE_CHANNELS_CLASS`, a stable name: renaming a DO class needs a migration). It declares the class with
  the declarative `exports` field (`"FyrqoChannels": { "type": "durable-object", "storage": "sqlite" }`), which
  replaces `migrations` for new Workers
  ([changelog 2026-06-30](https://developers.cloudflare.com/changelog/post/2026-06-30-declarative-do-class-exports/));
  if the app still uses `migrations` (the two are mutually exclusive) Fyrqo appends
  `{ "tag": "fyrqo-channels-v1", "new_sqlite_classes": ["FyrqoChannels"] }` instead.
- The fetch worker still runs hooks and the cross-site check (`handler.ts:791-796`), then forwards
  `/_fyrqo/ch/<name>` to `env.FYRQO_CHANNELS.get(idFromName(name))`, passing `locals` as JSON in an internal header
  that incoming requests can never set (stripped first). Channel `locals` must therefore be JSON-serializable on
  Cloudflare (dev warns when they are not).
- Inside the object, `FyrqoChannels` imports the app's channel modules and runs the existing `Hub`/`Session`
  (`packages/realtime/src/server.ts:152-195`) with a hibernation-aware transport: `ctx.acceptWebSocket(server)`
  instead of `accept()`, `webSocketMessage`/`webSocketClose` instead of listeners, and each connection's
  `{ id, rooms, data, locals, url }` kept with `serializeAttachment` (16 KiB limit per socket) so the hub is rebuilt
  from `ctx.getWebSockets()` after waking
  ([WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)). Billable
  duration does not accrue while hibernating, and the runtime answers pings without waking it. A message that would
  push an attachment past 16 KiB gets an error frame (RFC 9457 problem, `protocol.ts`).
- SSE + POST sessions are forwarded to the same object; an open SSE stream keeps it awake (no hibernation), which is
  acceptable for the fallback transport.
- One object per channel name. That caps one channel at one object's throughput; sharding by room is open
  question 4.
- `realtime: 'isolate'` keeps today's behaviour (no Durable Objects).

Rust: `fyrqo-worker` gets `ChannelsObject`, implementing `worker::durable::DurableObject` (`new`, `fetch`,
`websocket_message`, `websocket_close`, `websocket_error`; [trait](https://docs.rs/worker/0.9.0/worker/durable/trait.DurableObject.html))
over `fyrqo::realtime`'s `Session`/`Conn` (`crates/fyrqo/src/realtime.rs:65-146`), with `State::accept_web_socket`,
`State::get_websockets` and `WebSocket::serialize_attachment`/`deserialize_attachment`
([State](https://docs.rs/worker/0.9.0/worker/durable/struct.State.html),
[WebSocket](https://docs.rs/worker/0.9.0/worker/struct.WebSocket.html)). The generated crate declares
`#[durable_object] pub struct FyrqoChannels` delegating to it, and the shim re-exports the class. This closes
"Cloudflare (Rust): WebSocket not yet (needs Durable Objects)" (`docs/guide/realtime.md:56`).

### 7. Rust

**Raw access.** `crates/fyrqo` must not depend on `worker`. The `Platform` trait gets one defaulted method,
`fn as_any(&self) -> Option<&dyn std::any::Any> { None }`, which `WorkerPlatform` overrides. `fyrqo-worker` adds an
extension trait, so the call reads as requested:

```rust
use fyrqo_worker::CloudflarePlatform;           // fn cloudflare(&self) -> Option<&worker::Env>
let env = ctx.platform.cloudflare().ok_or_else(|| fyrqo::error::other("not on Workers"))?;
```

`WorkerPlatform` also keeps the `worker::Context` and `cf` it already receives (`fyrqo-worker/src/lib.rs:127-153`),
exposed as `cloudflare_ctx()` and `cloudflare_cf()`.

**Typed bindings.** `fyrqo sync` writes `.fyrqo/rust/bindings.rs` from the same merged config the TS types come
from (secret names from `.dev.vars` / `.env`, the files wrangler reads), and the app includes it with
`fyrqo_worker::bindings!();` (a proc macro in `fyrqo-macros`, re-exported by `fyrqo-worker`, that walks up from
`CARGO_MANIFEST_DIR` to `.fyrqo/rust/bindings.rs` and emits `compile_error!("run fyrqo sync")` if it is missing).
One accessor per binding, typed by kind, using the methods `worker::Env` 0.9 has
([Env](https://docs.rs/worker/0.9.0/worker/struct.Env.html)):

```rust
// Generated by fyrqo sync from wrangler.jsonc. Do not edit.
pub struct Bindings<'a>(pub &'a worker::Env);
impl Bindings<'_> {
    /// KV namespace `KV`.
    pub fn kv(&self) -> worker::Result<worker::KvStore> { self.0.kv("KV") }
    /// D1 database `DB` (main).
    pub fn db(&self) -> worker::Result<worker::D1Database> { self.0.d1("DB") }
    /// R2 bucket `FILES`.
    pub fn files(&self) -> worker::Result<worker::Bucket> { self.0.bucket("FILES") }
    /// Queue producer `JOBS` (jobs).
    pub fn jobs(&self) -> worker::Result<worker::Queue> { self.0.queue("JOBS") }
    /// Durable Object namespace `ROOMS` (Room).
    pub fn rooms(&self) -> worker::Result<worker::ObjectNamespace> { self.0.durable_object("ROOMS") }
    /// Service binding `AUTH` (auth).
    pub fn auth(&self) -> worker::Result<worker::Fetcher> { self.0.service("AUTH") }
    /// Workers AI `AI`.
    pub fn ai(&self) -> worker::Result<worker::Ai> { self.0.ai("AI") }
    /// Hyperdrive `PG`.
    pub fn pg(&self) -> worker::Result<worker::Hyperdrive> { self.0.hyperdrive("PG") }
    /// Analytics Engine dataset `EVENTS`.
    pub fn events(&self) -> worker::Result<worker::AnalyticsEngineDataset> { self.0.analytics_engine("EVENTS") }
    /// Var `FYRQO_MODE`.
    pub fn fyrqo_mode(&self) -> worker::Result<worker::Var> { self.0.var("FYRQO_MODE") }
    /// Secret `API_KEY`.
    pub fn api_key(&self) -> worker::Result<worker::Secret> { self.0.secret("API_KEY") }
    /// `IMAGES` (images): no wrapper in workers-rs 0.9.
    pub fn images<T: worker::EnvBinding>(&self) -> worker::Result<T> { self.0.get_binding("IMAGES") }
}
```

Kinds without a typed method in `worker` 0.9 (Images, Workflows, Vectorize, …) get the `get_binding::<T>` fallback.
Method names are the binding name in snake case; two bindings that collide are a sync error.

`#[fyrqo::export]` functions may take a first parameter `ctx: &fyrqo::Ctx` (hidden from the TS signature in
`rust.d.ts`, passed by the compiled TS), so `rust:` functions can reach `Bindings` on the Rust runtime. On the TS
runtime (Node-API addon in dev, the Wasm build on Workers, `docs/guide/rust-backend.md:59-64`) `cloudflare()`
returns `None`; that limit is documented.

**Generated entries.** `workerCrate` (`packages/cli/src/rust.ts:267-321`) gains, from attributes the crate scanner
already knows how to find (`packages/cli/src/crates.ts:118-153` finds `#[fyrqo::export]` the same way):

```rust
// in the app's server crate
#[fyrqo::scheduled]                       // one per app; dispatch on controller.cron() inside
pub async fn nightly(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext) {}
#[fyrqo::queue("jobs")]                   // one per queue; the generated entry dispatches on batch.queue()
pub async fn jobs(batch: worker::MessageBatch<Job>, env: worker::Env, ctx: worker::Context) -> worker::Result<()> {}
#[worker::durable_object] pub struct Counter { /* … */ }   // re-exported by the generated crate and the JS shim
```

and emits `#[worker::event(scheduled)]` / `#[worker::event(queue)]` wrappers
([event kinds](https://docs.rs/worker/0.9.0/worker/attr.event.html); `queue` needs the crate feature `queue`) and
`pub use app_crate::Counter;`. The JS shim (`rust.ts:325-339`) re-exports the classes from `index_bg.js` and adds
`scheduled`/`queue` to its default object. `email`, `tail` and Workflows have no `#[event]` kind or binding API in
`worker` 0.9, so a Rust app gets them from `src/worker.ts`: the shim bundles it with `Bun.build` and re-exports its
classes and handlers, so one deployment mixes a Rust `fetch` with TS Workflows. The `worker` version and feature list
move from the literal at `rust.ts:292` to `RUST_WORKER_CRATE` / `RUST_WORKER_FEATURES` in `defaults.ts`
(`"0.9"`, `["http", "d1", "queue"]`; 0.9.0 is the newest release, 2026-11-11,
[crates.io](https://crates.io/crates/worker)).

**Portable TS → Rust for `platform.env.X`.** Today `ctx.platform.env.X` is not mapped (`ctxMember`,
`packages/compiler/src/rust/emit.ts:359-381`, handles `params`, `locals`, `request`, `url`) and storage calls are
mapped only for `ctx.kv`/`ctx.db` (`emit.ts:811-838`). The compiler reads `.fyrqo/cloudflare/bindings.json` (name →
kind, written by sync/build) and maps:

| TS (inside a loader/action/endpoint/hook) | Rust | Notes |
| --- | --- | --- |
| `platform.env.NAME` where NAME is a var or secret | `ctx.env("NAME")` (`crates/fyrqo/src/ctx.rs:162`) | a string |
| `await env.KV.get(k)` / `get(k, 'json')` / `put(k, v, { expirationTtl })` / `delete(k)` | `ctx.binding_kv("KV")?.get/put/delete` | string values, like Workers KV (not `ctx.kv`'s JSON) |
| `await env.DB.prepare(sql).bind(...a).all()` / `.first()` / `.run()` | `ctx.binding_d1("DB")?…` | rows as objects, like `D1` in `fyrqo-worker/src/lib.rs:205-223` |
| `await env.FILES.get(k)` then `.text()` / `.json()`, `put(k, string)`, `delete(k)`, `head(k)` | `ctx.binding_r2("FILES")?…` | text and JSON bodies only |
| `await env.JOBS.send(body)` / `sendBatch([...])` | `ctx.binding_queue("JOBS")?.send(...)` | JSON bodies |
| anything else on a binding (AI, DO stubs, services, Hyperdrive, Analytics Engine, Images, `env.KV.list()`, R2 streams…) | compile error | "`platform.env.AI` (Workers AI) is not portable: call it from a `rust:` function with `Bindings`, or keep this route on the TS runtime." |

`binding_*` are methods on `Ctx` backed by a new object-safe `crate::platform::Bindings` trait in `fyrqo`
(`fn kv(&self, name) -> Result<Arc<dyn RawKv>>`, `d1`, `r2`, `queue`) that `Platform` exposes through
`fn bindings(&self) -> Option<&dyn Bindings> { None }`; `fyrqo-worker` implements it on `worker::Env`, and the
native server leaves it `None`, so the same compiled app fails with "binding KV: not available on this host" there,
exactly as the TS runtime would with no `env`.

### 8. `@fyrqo/data`: R2 file store and KV ISR cache

**R2 file store.** A new store next to `ctx.kv` and `ctx.db`, `ctx.files`, with the same driver model and options in
`@fyrqo/spec` so the Rust runtime reads them:

```ts
data: { files: { driver: 'r2', binding: 'FILES' } }   // or { driver: 'fs', path: '.data/files' } on servers
```

```ts
export interface FileStore {
  get(key: string): Promise<{ body: ReadableStream; size: number; type?: string; etag: string } | null>
  put(key: string, body: ReadableStream | ArrayBuffer | string, options?: { type?: string }): Promise<void>
  delete(key: string): Promise<void>
  list(prefix?: string): Promise<string[]>
}
```

`r2(bindings, name)` lives in `packages/data/src/index.ts` beside `cloudflareKv`/`d1` (`:56`, `:80`); `Driver` gains
`r2` and `fs` (`packages/spec/defs/index.ts:55-60`). Rust: `fyrqo::data::FileStore` with an `R2` impl in
`fyrqo-worker` (over `worker::Bucket`) and an `fs` impl in `fyrqo-server`. Portable TS maps `ctx.files.*` like
`ctx.kv.*` (`emit.ts:811`). (Its name is open question 6.)

**KV ISR cache.** `kvCache(bindings, name, { prefix })` implements `CacheStore` (`packages/server/src/cache.ts:21-27`)
over Workers KV: one entry per page (`JSON` of `CacheEntry`), `expirationTtl` = `revalidate +
isr.staleWhileRevalidate` (KV's 60 s minimum respected, as in `cloudflareKv`), and `keys()` through `list({ prefix })`
so `revalidatePath('/blog')` also drops `/blog?page=2` (`cache.ts:72-82`). It is declared as data, not code, so both
runtimes build it: `isr.store: { driver: 'cloudflare-kv', binding: 'ISR_CACHE' }` in `IsrOptions`
(`packages/spec/defs/index.ts:89-100`), prefix `ISR_KV_PREFIX = 'isr:'`. `app.cache` (a `CacheStore` object, TS only,
`handler.ts:63-66`) still wins when set. Rust: `fyrqo::cache::CacheStore` (`crates/fyrqo/src/cache.rs:17`) gets a
`WorkersKvCache` in `fyrqo-worker`. KV is eventually consistent (about 60 s across locations); the docs say so, and
that a stale page in another location for up to a minute is the trade-off for a shared cache.

### Defaults (`packages/config/src/defaults.ts`, mirrored to `crates/fyrqo/src/defaults.rs` by `bun run gen`)

| Constant | Value |
| --- | --- |
| `CLOUDFLARE_TARGET` | `'workers'` |
| `CLOUDFLARE_DIR` | `'cloudflare'` |
| `CLOUDFLARE_CONFIG_FILES` | `['wrangler.json', 'wrangler.jsonc', 'wrangler.toml']` (Wrangler's order) |
| `CLOUDFLARE_COMPATIBILITY_DATE` | the release's tested date: `'2026-12-01'` (workerd 1.20261203 supports up to 2026-12-03) |
| `CLOUDFLARE_COMPATIBILITY_FLAGS` | `['nodejs_compat']` |
| `CLOUDFLARE_ASSETS_BINDING` | `'ASSETS'` |
| `CLOUDFLARE_RUN_WORKER_FIRST` | `false` |
| `CLOUDFLARE_HTML_HANDLING` | `'drop-trailing-slash'` |
| `CLOUDFLARE_NOT_FOUND_HANDLING` | `'none'` |
| `CLOUDFLARE_ROUTE_RULES_MAX` | `100` (Cloudflare's limit; replaces the literal `90` at `index.ts:46`, keeping 10 spare as today) |
| `CLOUDFLARE_REALTIME` | `'durable-object'` |
| `CLOUDFLARE_CHANNELS_CLASS` / `_BINDING` | `'FyrqoChannels'` / `'FYRQO_CHANNELS'` |
| `CLOUDFLARE_DEV_PERSIST` | `true` |
| `WORKER_ENTRY` | `'worker.ts'` (under `srcDir`) |
| `ISR_KV_PREFIX` | `'isr:'` |
| `RUST_WORKER_CRATE` / `RUST_WORKER_FEATURES` | `'0.9'` / `['http', 'd1']` (step 11 adds `'queue'` with the queue entry that needs it) |

## Cost

- **Client size:** none. Everything here is server, build or dev code (`bun run size` unchanged).
- **Server bundle:** the worker entry grows by the re-exports; `FyrqoChannels` and `kvCache` are only bundled when
  used. `@fyrqo/server` takes no new dependency (`platform` typing is types only).
- **Dev:** one workerd (≈0.7 s start, measured) when the adapter is Cloudflare; a second one only with
  `src/worker.ts` classes or Durable Object realtime. Memory is the main cost on small machines.
- **Maintenance:** we now track Wrangler's config schema and its environment inheritance list, `wrangler types`'
  output shape (snapshot tests catch changes; an e2e canary re-runs the real tools) and `worker` releases. The
  redirect file, `wrangler types` and `getPlatformProxy` are public, documented Wrangler APIs; no `unstable_` API is
  used.

## Alternatives

- **Fyrqo writes the whole wrangler config from `fyrqo.config.ts`** (bindings as Fyrqo options). Rejected by the user,
  and rightly: it duplicates Cloudflare's schema, breaks `wrangler d1`/`kv`/`secret` commands that read the app's
  file, and every new binding kind would wait for a Fyrqo release.
- **Fyrqo's own typegen** from the config. More control, but `wrangler types` already types every binding kind,
  Durable Object RPC (`DurableObjectNamespace<import("./worker").Room>`) and strict var literals, and tracks new kinds
  for free. Rejected by the user; we only post-process its output.
- **Wrangler runtime types instead of `@cloudflare/workers-types`.** Conflicts with `lib.dom` in a mixed
  island/server project and fails under Bun (§2).
- **Cloudflare's Vite plugin / running the whole app in workerd in dev.** Full fidelity, but replaces Fyrqo's
  dev pipeline (ARCHITECTURE "Dev server": dev and production share one build) and makes every rebuild restart
  workerd. Could become `fyrqo dev --workerd` later for debugging runtime-specific issues.
- **Pages as the default.** Cloudflare puts new features (static assets with `run_worker_first`, Durable Objects in
  the same Worker, the `exports` field) on Workers; Pages Functions can't host Durable Object classes. Pages stays
  supported.
- **`Platform::cloudflare()` directly in `crates/fyrqo` behind a `cloudflare` feature** that pulls `worker` on
  wasm32. Simpler call site, but couples the core crate to workers-rs releases. The extension trait gives the same call
  site.
- **Rooms over a pub/sub service (Redis) on Cloudflare.** Extra infrastructure and no hibernation; Durable Objects are
  the platform's answer and are on the roadmap (`docs/guide/roadmap.md:36`).

## Adoption

Breaking for Workers users only in the output layout (`dist/cloudflare/_worker.js` → `dist/cloudflare/worker/` +
`assets/`), which nobody can depend on without hand-written config anyway.

Migration for an existing app (documented in `docs/guide/cloudflare.md`, and done by `fyrqo add cloudflare`):

1. Move bindings from the hand-written `wrangler.toml`/`jsonc` into a root `wrangler.jsonc` (keep the file; delete
   `main`, `assets`, `pages_build_output_dir`; Fyrqo writes them).
2. `bun add -d wrangler @cloudflare/workers-types`, `fyrqo sync`, then replace casts such as
   `platform as { env: { DB: D1Database } }` with `ctx.platform.env.DB`.
3. Deploy with `fyrqo build && wrangler deploy` (Workers) or keep `target: 'pages'` and
   `wrangler pages deploy`.
4. Apps with channels: nothing to do; rooms now span isolates. To keep the old behaviour, `realtime: 'isolate'`.
5. CI that ran `wrangler pages dev dist/cloudflare --kv KV --d1 DB` (like `e2e/runtimes/run.ts:188-205`) uses
   `wrangler dev` instead.

## Implementation plan

Each box is one PR. Every PR runs `bun run lint && bun run typecheck && bun run test && bun run size`.

- [x] **1. Defaults and options.** Add the constants above to `packages/config/src/defaults.ts`; regenerate
  `crates/fyrqo/src/defaults.rs` (`bun run gen`). Use `CLOUDFLARE_DIR` and `CLOUDFLARE_ROUTE_RULES_MAX` in
  `packages/adapters/cloudflare/src/index.ts`, `RUST_WORKER_*` in `packages/cli/src/rust.ts:292`. Tests:
  `scripts/defaults.test.ts` (parity, existing). *Done; `CloudflareAdapterOptions` has the options of the implemented
  steps (`target`, `dir`, `config`, `env`, `runWorkerFirst`, `dev.persist`); `realtime` and `isr` come with steps 8
  and 9.*
- [x] **2. Config merge.** New `packages/adapters/cloudflare/src/config.ts` (`readAppConfig`, `mergeWranglerConfig`,
  JSONC/TOML readers, checks), `index.ts` writes `worker/`, `assets/`, `wrangler.json` and
  `.wrangler/deploy/config.json`; `target: 'pages'` keeps the old layout. Tests: new
  `packages/adapters/cloudflare/test/config.test.ts` (table-driven merge: ownership, flags union, date max, env
  flattening via a stubbed reader, `exports` vs `migrations` for `FyrqoChannels`, every error), and
  `test/build.test.ts` (output tree snapshot for TS and Pages targets). *Done, with environment flattening in Fyrqo
  (resolved question 2) and `--cf-env`; the `FyrqoChannels` cases move to step 8. `e2e/adapters.test.ts` builds
  examples/basic for both targets, and `e2e/runtimes/run.ts` now runs the `cloudflare` and `rust-cloudflare` targets
  with `wrangler dev -c dist/cloudflare/wrangler.json` and a fixture `wrangler.jsonc` (the first part of step 13).*
- [x] **3. `Platform` interface.** `packages/router/src/types.ts` (`Platform`, `platform: Platform`),
  `packages/router/src/index.ts`, `packages/cli/src/index.ts` (export the type), `Conn.platform` in
  `packages/realtime/src/server.ts`. Tests: a type test in `packages/router/test/platform.test-d.ts` (augmentation
  types `ctx.platform.env.X`; un-augmented `{}` still accepts casts), `packages/realtime/test/realtime.test.ts`
  (`conn.platform` is the request's platform). *Done; the type test is `packages/router/test/platform.test.ts`, which
  runs `tsc` on two fixture programs (an augmentation applies to a whole program), and
  `packages/server/test/handler.test.ts` checks hooks, endpoints and channels get the same object.*
- [x] **4. Typegen.** `packages/adapters/cloudflare/src/types.ts` (spawn `wrangler types`, rewrite to
  `cloudflare.d.ts`, fallback without wrangler, hash cache), hooked from `packages/cli/src/app-types.ts` and the
  `sync` branch of `packages/cli/src/cli.ts:68-77`; peer deps in `packages/adapters/cloudflare/package.json`.
  Tests: snapshot of `cloudflare.d.ts` for a fixture config with every binding kind
  (`packages/adapters/cloudflare/test/fixtures/all-bindings.jsonc`) using a recorded `env.d.ts`, so unit tests need
  no wrangler; one test that runs real `wrangler types` and diff-checks the recorded file, skipped when wrangler is
  absent (CI installs it, like `e2e/runtimes/run.ts:83-94`). *Done; the real-wrangler test is `e2e/cloudflare.test.ts`
  (it installs wrangler and workers-types like the runtimes runner, so it always runs in the e2e job): it compares
  wrangler's `Env` with the recorded one, checks the import list against the real workers-types, and type-checks a
  route using `platform.env` with `lib.dom` in the same program.*
- [x] **5. Dev bindings.** `packages/adapters/cloudflare/src/dev.ts`, a `devPlatform` hook on the adapter object,
  `packages/cli/src/dev.ts` (start, swap on config change, dispose on exit, `waitUntil` wrapper). Tests:
  `e2e/dev.test.ts` gains a Cloudflare case: a loader reads and writes KV and D1 through `platform.env`, survives a
  rebuild, and sees a config change. *Done in `e2e/cloudflare.test.ts` (it needs the installed tools): an endpoint
  counts in a KV binding through `ctx.platform.env`, keeps counting across a rebuild and a `wrangler.jsonc` change
  (persisted in `.wrangler/state`), sees the changed var, and SIGTERM exits cleanly; plus a `getPlatformProxy` canary.*
- [x] **6. `src/worker.ts`.** Export scanning (oxc) in `packages/adapters/cloudflare/src/worker.ts`, new worker
  entry template in `index.ts`, `platformContext` in `packages/adapters/cloudflare/src/runtime.ts` exported as
  `fyrqo/cloudflare` (new entry in `packages/cli/package.json` exports, `packages/cli/src/cloudflare.ts`), island
  import guard in `packages/cli/src/build.ts`. Tests: unit tests for export scanning and every error; build snapshot
  of the generated entry.
  *Done. The entry calls `configure(options)` so `platformContext` reads the build's `data` options (shared through a
  `globalThis` symbol, so a second copy of the module sees them). `export *` is an error (it hides the class list);
  re-exports from other modules count as classes when capitalised. The deferred checks from §1 run here: a Durable
  Object or Workflow binding without `script_name` must name an exported class (or `FyrqoChannels`), `triggers.crons`
  needs `scheduled`, `queues.consumers` needs `queue`. `cloudflare:*` imports stay external. `src/worker.ts` with
  `target: 'pages'` is an error (Pages Functions run only `fetch`), and with the Rust runtime too until step 11.
  Typegen with `src/worker.ts` writes `.fyrqo/cloudflare/wrangler.types.json` (the app config, paths rebased, `main`
  set to the worker) and passes the secret files with `--env-file`, so Durable Object namespaces are typed from the
  real classes (`e2e/cloudflare.test.ts` type-checks an RPC call on a stub). The island guard is
  `workerClientGuard` in `packages/cli/src/crates.ts`.*
- [x] **7. Dev platform worker.** Background `wrangler dev` for `src/worker.ts` classes/handlers, `script_name`
  rewrite, `/_fyrqo/dev/scheduled`. Files: `packages/adapters/cloudflare/src/dev.ts`, `packages/cli/src/dev.ts`.
  Tests: `e2e/dev.test.ts` (a DO counter called from a loader; a queue message sent in an action reaches
  `queue`; the scheduled trigger runs).
  *Done (`packages/adapters/cloudflare/src/dev-worker.ts`). Verified first that Wrangler's dev registry connects a
  `getPlatformProxy()` to a separate `wrangler dev` for Durable Object RPC, queue delivery (producer in the proxy,
  consumer in the platform Worker) and `/__scheduled`. The platform Worker takes the app's name, so its Durable
  Object data in `.wrangler/state` is the same `wrangler dev` on the build would use; the proxy is renamed
  `<name>-fyrqo-dev` and reads a flattened copy of the config (Durable Object and Workflow bindings of exported
  classes get `script_name`, queue consumers and migrations dropped), so the secret files are passed explicitly in
  Wrangler's order (`devVarsFiles`). Both share one persist root (`dev.persist: false` uses a folder of the session).
  `node` is looked up on `PATH`; without it dev logs one line and runs bindings only. A restart stops the old
  platform Worker before starting the new one (same name in the registry); dev's exit also stops it. The CLI gained
  a `routes` field on the dev platform for `/_fyrqo/dev/*`, and passes `data` and a session `workDir`. The tests
  live in `e2e/cloudflare.test.ts` (it installs wrangler); CI's e2e job now sets up Node.*
- [x] **8. Realtime on Durable Objects (TS).** `packages/realtime/src/server.ts` (transport abstraction: attachment
  store, hub rebuild), new `packages/realtime/src/cloudflare.ts` (`FyrqoChannels`), forwarding in
  `packages/server/src/handler.ts` dispatch (`:787-812`) when `platform.env.FYRQO_CHANNELS` exists, config entries in
  `config.ts`. Tests: `packages/realtime/test/hibernation.test.ts` (hub rebuilt from attachments after a simulated
  hibernation; 16 KiB limit error frame), `packages/server/test/handler.test.ts` (forwarding, locals header stripped
  from incoming requests).
  *Done, with one object per room (resolved question 4) instead of per channel: a connection lives in the object
  `idFromName(JSON.stringify([channel, room]))` of the room it connected with (new client option `room`, sent as
  `?room=`. [RFC 0043](0043-portable-request-and-channel-safety.md) now requires explicit authorization and membership in `join`). The channel's own object (room `''`) indexes the room
  objects in its storage; `to(room)` is relayed to that room's object and `broadcast` fans out through the index.
  `presence(room)` and dynamic `join` stay per object. The DO class is `channelsObject(channels, options)` in
  `packages/realtime/src/cloudflare.ts` (`@fyrqo/realtime/cloudflare`), defined in the worker entry as
  `FyrqoChannels`; the Durable Object types are declared there, so the package needs no `cloudflare:` import.
  `serveChannel` gained `hub` and `hibernate` hooks, `Hub` a `Relay` and `restore()`. Responses from the stub are
  copied (their headers are immutable, and the handler adds its own). Channels use Durable Objects on Workers with
  the TS runtime unless `realtime: 'isolate'`; Pages, the Rust runtime (until step 11) and `fyrqo dev` keep the
  in-process hub. Verified on workerd in `e2e/runtimes` (two sockets in a room object; SSE shares the object).*

- [x] **9. Data: R2 and KV ISR (TS).** `packages/spec/defs/index.ts` (`Driver` + `r2`/`fs`, `DataOptions.files`,
  `IsrOptions.store`), regenerate spec; `packages/data/src/index.ts` (`r2`, `fsFiles`, `kvCache`), `ctx.files` in
  `packages/router/src/types.ts` and `packages/server/src/handler.ts`, schema in `packages/cli/src/schema.ts`
  (regenerates `docs/guide/config.md`). Tests: `packages/data/test/data.test.ts` (R2 and KV fakes: TTL floor,
  prefix listing, `revalidatePath` through `keys()`), `packages/server/test/cache.test.ts`.
  *Done. `FileStore` (`get`/`put`/`delete`/`list`), `r2` (streams buffered before upload: R2 needs a known length)
  and `fsFiles` (keys checked to stay inside the folder; content types kept in `.fyrqo-meta/`; folder default
  `DATA_FILES_DIR = '.data/files'` in defaults.ts, resolved against the root by the CLI) in `@fyrqo/data`;
  `ctx.files` on `RequestContext`. `kvCache` with `isrStore()` in `packages/server/src/cache.ts`; `CacheStore.set`
  gained an optional `{ ttl }` (seconds the entry can still be served: `revalidate + staleWhileRevalidate`), so KV
  entries expire. `@fyrqo/data` now depends on `@fyrqo/config` (for the default folder). Tests in
  `packages/data/test/data.test.ts` (both file drivers against one suite, paged listing, key checks, KV TTL floor)
  and `packages/server/test/cache.test.ts` (two handlers sharing pages through KV, `revalidatePath` via `keys()`).*

- [x] **10. Rust platform access and bindings.** `crates/fyrqo/src/platform.rs` (`as_any`, `bindings`, `Bindings`
  trait), `crates/fyrqo/src/ctx.rs` (`binding_kv/d1/r2/queue`), `crates/fyrqo-worker/src/lib.rs`
  (`CloudflarePlatform`, `Bindings` impl, keep ctx/cf), `crates/fyrqo-macros/src/lib.rs` (`bindings!`, `ctx`
  parameter in `#[fyrqo::export]`), `packages/cli/src/crates.ts` (hide `ctx` from `rust.d.ts`),
  `packages/adapters/cloudflare/src/rust-bindings.ts` (writes `.fyrqo/rust/bindings.rs`, `bindings.json`). Tests:
  `bindings.rs` snapshot for the all-bindings fixture; `cargo test -p fyrqo` for the trait defaults;
  `packages/cli/test/crates.test.ts` for the hidden `ctx` parameter.
  *Done. `Platform::as_any` and `Platform::bindings` (defaulted to `None`), the object-safe `Bindings` trait with
  `RawKv`/`RawD1`/`RawR2`/`RawQueue` in `crates/fyrqo/src/platform.rs`, `Ctx::binding_kv/d1/r2/queue` ("binding KV:
  not available on this host" elsewhere). `fyrqo-worker`: `CloudflarePlatform` on `dyn Platform` (`cloudflare()`,
  `cloudflare_ctx()`, `cloudflare_cf()`; `cf` now kept from the request's extensions), the raw impls, and the `queue`
  feature. Deviation: the `ctx: &fyrqo::Ctx` parameter of an export is not passed by compiled TS (exports are called
  through a JSON wrapper from helpers too, where no request is in scope); the wrapper fills it with
  `Ctx::detached()`, a context on the current request's platform without request data. `bindings!()` lives in
  `fyrqo-macros`, is re-exported as `fyrqo_worker::bindings!` and `include!`s the file it finds walking up from
  `CARGO_MANIFEST_DIR` (resolved question 7). The generator is `packages/adapters/cloudflare/src/rust-bindings.ts`,
  run by the adapter's `types` hook (sync and dev) and before the Rust Worker build; secret names come from the files
  Wrangler would load and `secrets.required`. Verified: the generated file for the all-bindings fixture compiles
  against workers-rs 0.9 on `wasm32-unknown-unknown`.*

- [x] **11. Rust entries and realtime DO.** `packages/cli/src/rust.ts` (`workerCrate`: scheduled/queue wrappers,
  `pub use` of DO classes, `FyrqoChannels`; shim re-exports and bundled `src/worker.ts`),
  `packages/cli/src/crates.ts` (scan `#[fyrqo::scheduled]`, `#[fyrqo::queue]`, `#[durable_object]`),
  `crates/fyrqo-worker/src/lib.rs` (`ChannelsObject`), `crates/fyrqo-macros` (the two attributes). Tests:
  `packages/cli/test` snapshot of the generated crate and shim; `cargo test -p fyrqo-worker` can't run on the host
  (wasm32-only crate), so behaviour is covered by step 13.
  *Done. `#[fyrqo::scheduled]` and `#[fyrqo::queue("name")]` are marker attributes (`pub async fn` checked);
  `scanCrate` records them and `#[durable_object]` structs (`CrateInfo.worker`). `workerCrate` emits
  `#[worker::event(scheduled)]`, `pub use` of each class and `FyrqoChannels` (`#[durable_object(websocket)]` over
  `fyrqo_worker::ChannelsObject`). Deviation: queues get one hand-written `wasm_bindgen` export instead of
  `#[worker::event(queue)]`, which fixes one message type for every queue; the export reads the batch's queue name
  and builds each consumer's `MessageBatch<T>`. `ChannelsObject` mirrors `@fyrqo/realtime/cloudflare` (room objects,
  the index object, attachments); `fyrqo::realtime` gained `Hub` per object with a `Relay`, `Session::restore`,
  `open_in`/`serve_in`, and `Platform::forward_channel`, which `WorkerPlatform` implements when `FYRQO_CHANNELS` is
  bound. `src/worker.ts` is bundled to `user.js` next to the Wasm (with the app's `data` options for
  `platformContext`); the shim re-exports both sides and refuses a handler or class defined twice.*

- [x] **12. Portable `platform.env`.** `packages/compiler/src/rust/emit.ts` (`ctxMember`, `awaitExpr`), reading
  `bindings.json` through `EmitOptions`, errors in `packages/compiler/src/rust/errors.ts`. Rust: `fyrqo-worker`
  implementations; `fyrqo-server` returns the "not on this host" error. Rust R2/ISR: `crates/fyrqo/src/data.rs`
  (`FileStore`), `crates/fyrqo-worker/src/lib.rs` (`R2`, `WorkersKvCache`), `crates/fyrqo-server/src` (`fs` files).
  Tests: `packages/compiler/test/rust.test.ts` (emitted code for each mapped call; the error text for AI, DO,
  `KV.list()`).
  *Done. `Emitter.bindingCall` maps the table in §7 (and `ctx.platform.env.NAME` for vars and secrets in
  `ctxMember`); the CLI reads `bindings.json` (`cloudflareBindings`) for `compileRustApp`. The messages live in
  `errors.ts` (`notPortableBinding`); a name missing from `bindings.json` is an error that asks for `fyrqo sync`
  when it is called, and an environment variable when it is read. R2 bodies are read as
  `(await env.F.get(k))?.text()` / `.json()`. Rust: `fyrqo::data::FileStore` with `Ctx::files_*` (`safe_key` as in TS),
  `R2` and `WorkersKvCache` in `fyrqo-worker` (`isr.store`, same `isr:` prefix), `FsFiles` in `fyrqo-server`
  (the `.fyrqo-meta` layout of `fsFiles`). Addition: TS `StoredFile` gained `text()` and `json()` so `ctx.files`
  reads are portable. Not done: the KV ISR entries have no TTL on the Rust runtime (the regeneration time is
  checked on read, as before).*

- [x] **13. End-to-end.** `e2e/runtimes/run.ts`: the `cloudflare` and `rust-cloudflare` targets run
  `wrangler dev` (from the redirect file) instead of `wrangler pages dev`, with a fixture app
  (`examples/cloudflare`, new) whose `wrangler.jsonc` has every binding kind Wrangler can simulate locally (KV, D1,
  R2, Queue producer+consumer, DO, service, vars, secrets via `.dev.vars`, Analytics Engine, Hyperdrive with a local
  connection string; AI and Images are typed but only called behind a flag, since AI always bills the account).
  The smoke test (`e2e/runtimes/smoke.ts`) adds: each binding read/written from a loader on both runtimes; `ctx.files`
  on R2; ISR `HIT/STALE/MISS` across two requests with the KV store; a queue round trip; a cron trigger via
  `/__scheduled`; two WebSocket clients in one room seeing each other's messages, with the DO hibernated in between
  (wrangler dev supports hibernation locally). Byte-identical HTML between the two runtimes as in
  `scripts/rust-parity.ts`. Plus `e2e/package.test.ts`: a packed app with the adapter builds without wrangler
  installed.
  *Done. `examples/cloudflare` binds vars, a `.dev.vars` secret, KV, D1, R2, a queue (producer and consumer in
  `src/worker.ts`), a user Durable Object and a cron; `fyrqo.config.ts` puts `ctx.kv`/`ctx.db`/`ctx.files` and the ISR
  store on them. `e2e/runtimes/run.ts` gains `cloudflare-app` and `rust-cloudflare-app` (the fixture under
  `wrangler dev --persist-to <fresh dir> --test-scheduled`): vars and secret, KV, D1, R2 and `ctx.files` from one
  route on both runtimes, ISR `MISS/HIT/STALE` on KV, a queue round trip, `/__scheduled`, two WebSocket clients in a
  room on `FyrqoChannels`, and byte-identical home pages. The checks live in `run.ts` next to `checkChannels`, not in
  `smoke.ts`, since only these two targets have the bindings. `e2e/package.test.ts` builds a packed app with the
  adapter and no wrangler. Found on the way: the generated Worker crate needs `wasm-bindgen` as a direct dependency for
  `#[durable_object]`, and `RustContext.worker` lacked the step-11 options. Not done: service, Analytics Engine,
  Hyperdrive and AI bindings are not in the fixture (TS-only and not portable, so they add no Rust coverage); the
  checks do not force the object to hibernate between messages. The `wrangler dev` runs need Node and are covered by
  the CI `runtimes` job.*
- [x] **14. Docs and starter.** New `docs/guide/cloudflare.md` (frontmatter `section: Deploy`, after `pwa.md`):
  setup, `wrangler.jsonc` ownership table, typed bindings, dev, `src/worker.ts`, Durable Objects realtime, Rust
  bindings, environments, migration. Update `docs/guide/deployment.md:53-66` (point to the new page; Workers default;
  remove the cast example), `docs/guide/storage.md` (`ctx.files`, R2, KV ISR), `docs/guide/realtime.md:52-58` (table:
  Cloudflare TS and Rust both "yes" with Durable Objects; rooms across isolates), `docs/guide/rendering.md` (ISR
  store), `docs/guide/data-loading.md:17` and `middleware.md:49` (`platform` is typed), `docs/guide/rust-backend.md`
  (`ctx` parameter, `Bindings`), `docs/guide/roadmap.md:36,43` (move to done). `fyrqo add cloudflare` in
  `packages/cli/src/add.ts`; changeset.
  *Done. `docs/guide/cloudflare.md` (order 7) holds what `deployment.md` had, plus setup, channels, storage, Rust,
  options and the migration list; `deployment.md` keeps a short section that points there. `realtime.md`,
  `storage.md`, `rendering.md`, `data-loading.md`, `middleware.md` and `rust-backend.md` were updated by the steps
  that changed them. `fyrqo add cloudflare` (`setupCloudflare` in `add.ts`) installs the adapter, wrangler and the
  Workers types, writes `wrangler.jsonc` when there is no config (else lists `main`, `assets.directory`,
  `pages_build_output_dir` to remove; it doesn't edit the user's file) and sets `cloudflareAdapter()` in
  `fyrqo.config.ts` when no other adapter is set. The starter gains `--adapter cloudflare` (either backend) with the
  same `wrangler.jsonc`; the three exported templates are unchanged, and there is no `cloudflare-app` entry in
  `scripts/export-templates.ts` yet, since the templates repo would need it added in the same change.*

## Resolved questions

1. **`run_worker_first` default.** `false`: static files first, as on every other Fyrqo host.
   `runWorkerFirst: 'routes'` is there for apps whose hooks must see every route request.
2. **Reading the app config.** Fyrqo implements Wrangler's documented inheritance rules itself (`flattenEnv`, small
   and unit-tested), so `--cf-env` works without wrangler installed and no `unstable_` API is used. The lists follow
   wrangler 4.171.1; unknown keys are not inherited, the safe side for bindings.
3. **Bun and wrangler.** (a): under Bun, wrangler is used as-is for `wrangler types --include-runtime=false` and
   `getPlatformProxy()`, both verified working, and `e2e/cloudflare.test.ts` is the CI canary for them. `wrangler dev`
   does not work under Bun (Miniflare's request forwarding needs undici's `dispatcher`), so the e2e runners and step 7
   run it with Node.
5. **`compatibility_date` when the app's is older.** Raised to Fyrqo's tested date with a build note, not a failure.
4. **Channel sharding.** One Durable Object per room, its id from the room name (`idFromName`), using the
   hibernation API. `broadcast` and `presence` stay exact within a room.
6. **Naming.** `ctx.files` for the R2/filesystem store, and a new public entry point `fyrqo/cloudflare` for
   `platformContext` and the Durable Object helpers.
7. **Rust bindings file location.** Generated under `.fyrqo` and included by a proc macro / `include!`, so the app's
   crate is never edited.
8. **Workers AI in e2e.** Type-only in CI (the all-bindings fixture types `AI: Ai`); nothing calls it.

## Unresolved questions

None.
