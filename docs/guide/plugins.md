---
title: Plugins
description: definePlugin() adds before and after hooks, typed values on ctx, a key in rules, routes, onStart and onStop, build steps and config checks; plugins listed in fyrqo.config.ts run around the app, on every runtime.
section: Data & server
order: 16
---

# Plugins

A plugin is a value made with `definePlugin()` and listed in `plugins` in `fyrqo.config.ts`. It can add:

- `before` and `after` hooks, with the same signatures as the [hooks](/docs/middleware) in `src/hooks.ts`;
- typed values on `ctx` (`derive`);
- a key in `rules`, checked by a schema;
- routes;
- `onStart` and `onStop`;
- build steps;
- a check of the config (`validate`).

Nothing runs unless you list it. An app with no plugins runs none of this code. Fyrqo's own CORS, rate limits, response cache, compression, ETags, security headers, sessions, idempotency keys, OpenAPI, health checks, metrics, logs, request ids, profiles and telemetry are [built-in plugins](#built-in-plugins), listed the same way.

```ts title="src/plugins/tenant.ts"
import { s } from 'fyrqo/openapi'
import { definePlugin, json } from 'fyrqo/server'

export const tenant = (options: { header: string }) =>
  definePlugin({
    name: 'tenant',
    // Its key in `rules`: typed and checked at every level.
    rules: s.object({ required: s.boolean() }),
    // Put on `ctx` for everything inside the plugin: `ctx.tenant`, typed.
    derive: (ctx) => ({ tenant: ctx.request.headers.get(options.header) ?? 'public' }),
    before: (ctx, rule) => {
      if (rule?.required && ctx.tenant === 'public')
        return json({ message: `${options.header} is required` }, { status: 400 })
    },
    after: ({ ctx, response }) => {
      response.headers.set('x-tenant', ctx.tenant)
    },
  })
```

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { tenant } from './src/plugins/tenant.ts'

export default defineConfig({
  plugins: [tenant({ header: 'x-tenant-id' })],
})
```

This tenant is what the client says it is: anybody can send the header. That is right when a proxy in front of the app
sets it on every request. Otherwise take the tenant from `ctx.session` or from the host name.

The config itself reaches the built server as JSON, and functions don't survive JSON. So the build does not serialize `plugins`. It takes the list out of `fyrqo.config.ts` as code and bundles it into the server, the way `src/hooks.ts` is bundled. The rest of the config (the adapter, build options) is not bundled. `fyrqo dev` and `fyrqo preview` run the same bundle.

## The list on the server

The server makes the list again each time it starts. It runs this part of `fyrqo.config.ts`:

- the list, wherever you wrote it: in the config, in a constant, or in an object you spread into the config;
- the imports, constants and functions that the list uses;
- whatever may change these: `options.strict = true`, `rules.deny('/admin').deny('/internal')`, a variable that a plugin reads, an import whose file sets something up;
- the checks of these, such as `if (!secret) throw new Error('Set SECRET')`.

**It reads the server's environment.** A variable that the list uses has the value it has where the server starts, so set it there too. Only `process.env.NODE_ENV` keeps the value it had in the build. A [Rust server](#rust) keeps the list and the options of the build.

**It must be the same list.** The server compares the names of your plugins with those of the build. If one is missing, new or in another place, the server does not start:

```
[fyrqo] `plugins` in fyrqo.config.ts gives another list here than in the build: without login. The list runs again when the server starts. Set the environment variables it reads as they were for the build, or build again with these.
```

The options are not compared, because they can differ between servers on purpose. To turn a plugin on and off without a new build, always list it, give it an option, and read that option in its hooks.

The [built-in plugins](#built-in-plugins) are fixed by the build. The server does not compare them.

**The build must be able to follow it.** When the source does not show which list counts, the build stops with the line, the reason and what to write:

| The build stops at | Write |
| --- | --- |
| `export default withLogin(defineConfig({ … }))` | `export default defineConfig({ …, plugins: [login()] })` |
| `{ plugins: [login()], ...shared }`, with `shared` from another file | `{ ...shared, plugins: [login()] }` |
| `{ ...(ready && { plugins: [login()] }) }` | `{ plugins: ready ? [login()] : [] }` |
| `config.plugins.push(login())` | The change on a constant that holds the list, above the config: `plugins.push(login())` |
| `login({ file: import.meta.dir + '/users.json' })` | A path from an environment variable, or from the folder the server starts in |

A whole list may come from another file: `import { plugins } from './plugins.ts'`.

The build follows the functions of your app to see what they change, in other files too. It does not read packages: a call that gives a package's function something the list uses runs on the server as well, and so does a package that the config imports only for what it does, `import 'reflect-metadata'`. The rest of the config runs in the build only.

## Order

`derive` and `before` run in the order of the list. `after` runs in reverse, the way middleware nests:

```
tenant.derive → tenant.before → audit.derive → audit.before
  → src/hooks.ts before → layouts' before → route's before → method's before → handler
  → method's after → route's after → layouts' after → src/hooks.ts after
→ audit.after → tenant.after
```

Plugins wrap `src/hooks.ts`, the layouts, the routes and the methods. They run for routed requests, which includes their own routes. `handle` in `src/hooks.ts` runs before routing, so it is outside every plugin, and its `ctx` has no plugin values. Channel connections and the error page of a URL that no route matches run no plugin, so their `ctx` has no plugin values either. If one of your plugins has a `derive`, a `before` or a Rust half, that page is drawn [without the layouts that load data](/docs/error-handling#what-a-refused-visitor-sees).

### What answers before the plugins

The plugins enter just before the app's hooks and the guards. What refuses a request on its URL and headers alone answers first, so a refused request runs no plugin code (no `derive`, `before` or `after`):

```
trailing slash 308 → handle → routing → search 400 → locale redirect
  → rate limit 429 → missing credential 401 → cross-site form 403 → body limit 413
  → plugins → hooks and guards, from the outside in → handler
```

- **Guards see the plugins' values.** A guard can read `ctx.tenant`.
- **The app's `after` hooks still see refusals.** A 429 or 401 passes through `src/hooks.ts`'s `after`, as on an app without plugins. The plugins' `after` does not run, since they never entered.
- **The plugins' `after` is outermost.** It sees the response as the client gets it from the route: the `Deprecation` and `Sunset` headers of a deprecated operation, a `504` from `timeout`, an error page.

- **A `before` that answers.** It skips what is inside. The `after` hooks of the plugins already entered still run, including its own.
- **`locals`.** A `before` may return `{ locals }`, as hooks do.
- **Cached routes.** The plugins run for every request, around the cached copy. A `before` may refuse one, so a route with `revalidate` that it runs for is [cached by the server alone](/docs/rendering#behind-a-guard-or-a-hook), not by a CDN.
- **Errors.** A plugin that throws answers with the error page.

## Built-in plugins

Import the features you want from `fyrqo/plugins` and list them once in the config or in a service. Route rules can also enable the features they use.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cache, compression, cors, etag, rateLimit, securityHeaders } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [
    cors({ origins: ['https://app.example.com'], credentials: true }),
    rateLimit({ '/api/*': { limit: 100, window: 60 } }),
    cache({ cdn: { host: 'cloudflare' } }),
    compression(),
    etag(),
    securityHeaders({ preset: 'strict' }),
  ],
})
```

- **`cors(options)`**: cross-origin access for browsers on other origins. Preflights get a `204`, or a `403` for an origin not listed. A route's `rules.cors` still goes over it. Its options are those of `backend.cors` in the [configuration](/docs/config#all-options).
- **`rateLimit(paths)`**: limits by path, counted in `ctx.kv`, with a `429` and the IETF `RateLimit` fields. A route's `rules.rateLimit` (or `export const rateLimit`) adds its own. [Rate limits](/docs/sessions#rate-limits).
- **`cache(options)`**: the response cache's `store`, `maxEntries` and `maxHosts`, and `cdn`, which purges a CDN by tag and adds its tag header. Routes with `revalidate` are cached in memory without it. [Caching](/docs/caching#purging-the-cdn-by-tag).
- **`compression(options)`**: brotli and gzip for text answers from Fyrqo's own servers. `compression()` uses the defaults; settings are `server.compression`'s. [Compression](/docs/caching#compression).
- **`etag()`**: a weak `ETag` on pages and `json()` answers, and `304`s. [ETag and 304](/docs/caching#etag-and-304).
- **`securityHeaders(options)`**: everything `security` holds. That includes `preset: 'strict'`, the CSP with its hashes, `cspNonce`, `sri`, Trusted Types, HSTS, framing, COOP, CORP, `Permissions-Policy`, `scripts` and change reports. [Headers & security](/docs/security).

- **`sessions(options)`** enables [sessions](/docs/sessions). Pass `{ store: 'kv' }` to keep the data in a store. Put keys in the server environment.
- **`idempotency({ ttl })`** sets the default retention in seconds for [routes that export `idempotent`](/docs/sessions#idempotency-keys). A route can override it.
- **`openapi(options)`** generates the [OpenAPI document](/docs/openapi#the-document-and-the-reference-page). Use `serve: false` with `output` to write only a file.
- **`apiDocs(options)`** serves the [reference page](/docs/openapi#the-document-and-the-reference-page). It can use a generated document without exposing a JSON endpoint. No guard runs for it: [check its address in `handle`](/docs/openapi#the-reference-page).
- **`health()`** enables liveness and readiness. **`metrics()`** serves [Prometheus metrics](/docs/deployment#health-readiness-and-metrics). Move them behind a private listener with `server.admin`.
- **`profile(options)`** enables memory readings and profiling. **`telemetry(options)`** sends traces and metrics to an OTLP collector. **`logs(options)`** writes [access logs](/docs/deployment#access-logs). **`requestId(options)`** adds a request identifier.

Example with a stage policy and no public documentation in production

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { apiDocs, health, metrics, openapi, requestId } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [
    health(),
    metrics({ production: true }),
    requestId(),
    openapi({ enabled: { dev: true } }),
    apiDocs({ enabled: { dev: true } }),
  ],
})
```

**Build cost.** The generated handler includes the parts it uses. Bun, Node and Deno adapters drop unused host features from the final bundle, keeping ones enabled in any runtime stage. A hand-written server and preview can still accept runtime options. The Rust build selects Cargo features on `fyrqo` and `fyrqo-server`. Telemetry uses the metrics collector even when the scrape endpoint is off. None of these plugins adds JavaScript to your application pages.

Rules naming `cors` or `rateLimit` and routes exporting `idempotent` include support automatically. The build looks for those names in sources, so a mention can include code without enabling it. A limit or idempotent operation missing its implementation fails closed. With CORS off the server sends no cross-origin access headers.

### Where they run

A built-in runs at its own place in the request, the same place as before it was a plugin. CORS preflights are answered first, before `handle`. The `429` comes before the `401`, the cross-site `403` and the `413`. The security headers, the CDN tag and the `ETag` go on the finished answer, and compression is done by the server. All of these places come before the plugins, or after them on the way out (see [What answers before the plugins](#what-answers-before-the-plugins)).

A third-party plugin cannot take one of these places, because they hold only Fyrqo's code:

- **Only options.** A built-in is just its name and options (JSON). The build reads them, and both runtimes run Fyrqo's own code for them.
- **The names are taken.** `definePlugin()` reserves all these names. A value in `plugins` with one of them and anything besides `options` (a hook) is a config error.
- **Their place is fixed.** The plugins of the list still enter after the `413`, before the app's hooks and the guards, whatever their place in the list. So no plugin can run before the rate limit or the credential check.

### From the old keys

The config keys these replace keep working until 1.0, with the same behaviour. Each prints one warning per start, naming the plugin and the line to write instead. `fyrqo doctor` lists them.

| Old key | Plugin |
| --- | --- |
| `backend.cors` | `cors(…)` |
| `app.rateLimit` | `rateLimit(…)` |
| `app.cache`, `app.cdn` | `cache({ …, cdn })` |
| `server.compression` | `compression(…)` |
| `app.etag: true` | `etag()` |
| `security` | `securityHeaders(…)` |
| `app.session` | `sessions(…)` |
| `api.openapi` | `openapi(…)` |
| `api.docs` | `apiDocs(…)` |
| `server.health`, `server.metrics`, `server.profile` | `health(…)`, `metrics(…)`, `profile(…)` |
| `server.telemetry`, `server.logs`, `server.requestId` | `telemetry(…)`, `logs(…)`, `requestId(…)` |

For `true` use a call with no arguments, for `false` omit the plugin, and for an options object pass the object to the factory. The old OpenAPI and docs objects defaulted to `enabled: false`. Their factories enable the feature when listed, so keep any explicit stage policy or pass `enabled: false` to preserve the previous default. If a custom plugin shares a built-in name, rename it and its rule keys.

```
[fyrqo] `security` is the securityHeaders() plugin now (RFC 0031), and works until 1.0: write `plugins: [securityHeaders({"preset":"strict"})]` (import { securityHeaders } from 'fyrqo/plugins') and remove `security`.
```

If both are set, the plugin's options are used, with a warning to remove the key. Route rule keys stay as they are: `rules.cors`, `rules.rateLimit` and `rules.cache`.

A handler made by hand with `createHandler` from `fyrqo/server` has every built-in, as before. The server entry the build writes uses only the ones the app lists.

## derive

`derive(ctx)` returns an object, and its keys are added to `ctx` for everything inside: later plugins, hooks, guards, loaders, actions and handlers.

A key that `ctx` already has is an error, never an overwrite. That covers `ctx`'s own keys (`params`, `locals`, …) and another plugin's. `derive` runs before the plugin's `before`, and it still runs when the plugin's rule is `null`, so the type always holds.

A route with `revalidate` is [rendered for everybody](/docs/rendering#what-a-cached-copy-is-made-from), and `derive` runs for that render too. Its `ctx` has the URL and the host's `platform`, and nothing of a visitor: no header, cookie or address. So `ctx.tenant` above is `'public'` there, whoever asks. A page that differs by tenant needs the tenant in its URL, or no `revalidate`. When `derive` throws there, the route is not cached, and the log says why.

## Rules

A plugin with `rules` (any Standard Schema: `s`, Zod, Valibot) owns that key in `rules`, the same [route rules](/docs/routing) the built-in keys (`cache`, `rateLimit`, `bodyLimit`, …) live in. You set it at the same four levels:

```ts title="fyrqo.config.ts"
export default defineConfig({
  plugins: [tenant({ header: 'x-tenant-id' })],
  rules: { '/api/*': { tenant: { required: true }, rateLimit: { limit: 100, window: 60 } } },
})
```

```ts
// src/routes/(admin)/+layout.tsx: everything below it
export const rules = { tenant: { required: true } }
```

```ts title="src/routes/api/status/+server.ts"
import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const rules = { tenant: null } // off here

// This method only.
export const POST = route({ rules: { tenant: { required: true } } }, () => json({ ok: true }))
```

- **Levels.** From outer to inner: the config's `rules` by path, layouts (outermost first), then the page or endpoint (`export const rules`), then the method (`route({ rules })`; for a page's `POST`, its `action`'s). These are the route rules' own levels.
- **Precedence.** The most specific level that sets a key wins, as for every key. `fyrqo routes` shows a plugin's rule and the level it came from with the built-in ones.
- **Config values.** A path rule in the config is JSON, and its key must name a listed plugin; an unknown key is an error that lists the keys there are.
- **Names.** A plugin can't be named after a built-in key (`cache`, `cors`, …): `definePlugin` refuses it.
- **API versions.** An endpoint picked by its `Api-Version` header gets the rules of the version's route, the plugins' keys included, over the config's for the path requested (`/users`) and for its own (`/v2/users`).
- **`undefined`.** No level sets the key: `before` and `after` get `undefined`.
- **`null`.** Turns the plugin's `before` and `after` off for that request. Its `derive` still runs.
- **Checking.** The value is checked against the plugin's schema, once per route and method. The hooks get the parsed value, with defaults applied. A value the schema refuses answers with the error page, naming the plugin and the route.

## Types

`fyrqo sync` (and every build) writes `.fyrqo/types/plugins.d.ts` from the `plugins` in your config:

- `ctx` (`RequestContext`) gets what each installed plugin's `derive` returns;
- `Rules` gets each plugin's key, with its schema's type.

A plugin you have not listed adds nothing. `ctx.auditor` from an unlisted plugin is a type error, and so is a `rules` key no listed plugin owns. Use `satisfies Rules` to check a module's `rules`:

```ts
import type { Rules } from 'fyrqo/server'

export const rules = { tenant: { required: true } } satisfies Rules
```

Inside its own hooks, a plugin's `ctx` has its own `derive`, not the other plugins' (`PluginContext & D`). A plugin can't depend on another plugin's types.

## Routes, lifecycle, build steps, checks

```ts
definePlugin({
  name: 'statusPage',
  routes: {
    '/_status': () => Response.json({ ok: true }), // GET (and HEAD)
    '/_status/echo': { POST: async (ctx) => new Response(await ctx.request.text()) }, // by method
  },
  onStart: async ({ env, kv, db }) => { /* open connections, warm caches */ },
  onStop: async ({ env }) => { /* close them */ },
  build: { files: ({ runtime, dev }) => ({ '.well-known/status.json': '{"v":1}' }) },
  validate: (config) => (config.port === 80 ? 'port 80 needs privileges' : undefined),
})
```

- **`routes`.** Served as endpoints, with the plugins around them. A URL an app route or another plugin already has stops the start with an error, and so does a plugin name listed twice.
- **`onStart`.** Runs in the list's order, after which `onStart` in `src/hooks.ts` runs. If one throws, the server does not start: what already started is stopped again, last first, and the error names the plugin.
- **Listeners first.** `fyrqo/serve` (Bun, Node, Deno) and the Rust server open every listener first: each [`server.listen`](/docs/deployment#where-it-listens) address, HTTPS (its certificate loaded, mutual TLS set up), HTTP/3 and the admin port. Then `onStart` runs. Requests that arrive meanwhile wait for it, the readiness endpoint answers `503` with `{"status":"starting"}`, and the health endpoint answers. A failed `onStart` closes every listener. Jobs and schedules start after `onStart`. With several worker processes, each one runs `onStart` for itself.
- **`onStop`.** Runs when the server stops (a signal or `stop()`): it stops accepting, the open requests drain, with the answers that are still streamed, then `onStop` runs, `src/hooks.ts` first, then the plugins in reverse, and the connections still open (event streams) are closed last. All of it fits in `server.shutdown.timeout`; however long the requests take, `onStop` has a second of it. A failure is logged and the rest still run. A signal that comes while `onStart` still works ends the server without waiting for it, once the plugins that have started had their `onStop`.
- **Hosts that never start.** On Workers and serverless functions, the first request runs `onStart`, never the Worker's global scope (where Workers refuse timers, random values and `fetch`). If it fails, that instance answers `503` with `Retry-After`. `fyrqo dev` stops the old app and starts the new one on each rebuild.
- **`build.files`.** Writes files into the client output, served as static files on both runtimes. A path outside the output is an error.
- **`validate`.** Gets the config as written when it is read. A message it returns is a warning naming the plugin. A throw stops the build or the dev server.

`onStart` and `onStop` can also be exported from `src/hooks.ts` without any plugin. There they compile to Rust with the rest of the file, and get the same `env` and stores on both runtimes ([Portable TS](/docs/rust-backend#portable-ts)).

## Rust

On a Rust build (`backend.runtime: 'rust'`), a plugin runs on the Rust server through its Rust half. The half is a type that implements `fyrqo::Plugin`, in a crate the build links, made by a `#[fyrqo::plugin]` function:

```rust title="server/src/lib.rs"
#[derive(serde::Deserialize)]
pub struct TenantOptions {
    pub header: String,
}

pub struct Tenant {
    header: String,
}

#[fyrqo::plugin]
pub fn tenant(options: TenantOptions) -> Tenant {
    Tenant { header: options.header }
}

impl fyrqo::Plugin for Tenant {
    fn name(&self) -> &str {
        "tenant"
    }

    fn derive<'a>(&'a self, ctx: &'a std::sync::Arc<fyrqo::Ctx>) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::Value>> {
        let tenant = ctx.headers.get(self.header.as_str()).and_then(|v| v.to_str().ok()).unwrap_or("public");
        let derived = fyrqo::Value::object([("tenant", fyrqo::Value::str(tenant))]);
        Box::pin(async move { Ok(derived) })
    }

    fn before<'a>(
        &'a self,
        ctx: &'a std::sync::Arc<fyrqo::Ctx>,
        rule: &'a fyrqo::Value,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::plugin::Before>> {
        Box::pin(async move {
            if rule.get("required").truthy() && ctx.derived("tenant").to_js_string() == "public" {
                let message = format!("{} is required", self.header);
                return Ok(fyrqo::plugin::Before::Answer(fyrqo::json_status(
                    &fyrqo::serde_json::json!({ "message": message }),
                    400,
                )));
            }
            Ok(fyrqo::plugin::Before::Next(fyrqo::Value::Undefined))
        })
    }

    fn after<'a>(
        &'a self,
        ctx: &'a std::sync::Arc<fyrqo::Ctx>,
        _rule: &'a fyrqo::Value,
        mut response: fyrqo::Response,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<fyrqo::Response>> {
        Box::pin(async move {
            if let Ok(v) = fyrqo::http::HeaderValue::from_str(&ctx.derived("tenant").to_js_string()) {
                response.headers_mut().insert("x-tenant", v);
            }
            Ok(response)
        })
    }
}
```

Write each hook of the TS half in the Rust half too. One that is missing does nothing on the Rust server: without
`before`, the `required` rule above would refuse nobody. The trait also has `routes()`, `on_start(app)` and
`on_stop(app)`.

The TS half names it, with the options it is made with (JSON):

```ts
export const tenant = (options: { header: string }) =>
  definePlugin({ name: 'tenant', /* … */ rust: { plugin: 'my_crate::tenant', options } })
```

- **Same contract.** The Rust side keeps the same order, the same rules (the four levels, `null`, what answers before the plugins) and the same lifecycle. Compiled routes read `ctx.tenant` as they read any `ctx` key, and a Rust hook reads it with `ctx.derived("tenant")`.
- **Literal rules.** On a Rust build, `rules` must be written as literals.
- **Rule values.** The Rust half gets each rule as written. Defaults a TS schema would add are not applied there, so write a rule's values out when both runtimes read it.
- **Options.** The build writes `options` into the binary. Read what differs between servers, and every secret, from `app.env` in `on_start`.
- **Missing hooks.** A Rust build reads your crate's source and compares the two halves. It stops when only the TS half has a `before`, because the Rust server would let through what that one refuses. It also stops when nothing in the Rust half reads the plugin's rule. Any other hook that only the TS half has is a warning. `fyrqo dev` stops for the same reasons in an app with the Rust runtime. When the source doesn't show the hooks, because the type comes from another crate or a macro writes the `impl`, the build can't compare them. It warns and lists the hooks to check.
- **No Rust half.** The Rust server runs without such a plugin, and a Rust build warns and names it. When the plugin has a `before`, the build stops, because nothing would refuse on the Rust server what the plugin refuses. If the app is safe without it, say so with `rust: false` in the plugin, or in the list for a plugin that isn't yours: `plugins: [{ ...gate, rust: false }]`. The build then goes on, with a warning.
- **Unknown path.** A `rust.plugin` path that no linked crate has is an error.

`examples/rust-app` has the `tenant` plugin in both languages, with parity cases comparing the two servers.

## Testing a plugin

`pluginConformance` from `fyrqo/test` runs a plugin through the API's promises, in the style of the [driver checks](/docs/storage). It checks:

- the order;
- that what `derive` returns is on `ctx` inside;
- the rule at each level;
- that `null` turns it off;
- that a refused rule answers with the error page;
- that `onStart` and `onStop` run once each.

```ts title="test/tenant.test.ts"
import { test } from 'bun:test'
import { pluginConformance } from 'fyrqo/test'
import { tenant } from '../src/plugins/tenant.ts'

for (const c of pluginConformance(tenant({ header: 'x-tenant-id' }), {
  request: { headers: { 'x-tenant-id': 'acme' } },
  rule: { required: true },
  invalidRule: { required: 'yes' },
}))
  test(c.name, c.run)
```

## API

<!-- api:start fyrqo/server: definePlugin, Plugin, PluginSpec, PluginRoute, PluginBuild, PluginBuildInfo, PluginRust, RunningApp, Rules (generated by scripts/gen-api-docs.ts) -->

### `definePlugin`

Makes a plugin: `export const tenant = definePlugin({ name: 'tenant', derive, before, … })`. A factory that takes
options and returns one types them: `export const tenant = (o: TenantOptions) => definePlugin({ … })`.

```ts
function definePlugin<const N extends string, D extends object = Record<never, never>, S extends RuleSchema | undefined = undefined>(spec: PluginSpec<N, D, S>): Plugin<N, D, RuleOf<S>>
```

### `Plugin`

A plugin: what `definePlugin()` returns, and what `plugins` lists.

| Member | Type | What it is |
| --- | --- | --- |
| `name` | `N` |  |
| `rules?` | `RuleSchema \| undefined` |  |
| `derive?` | `(ctx: PluginContext): D \| Promise<D>` |  |
| `before?` | `(ctx: PluginContext & D, rule: R \| undefined): PluginBeforeResult` |  |
| `after?` | `(input: { ctx: PluginContext & D; response: Response; rule: R \| undefined; }): PluginAfterResult` |  |
| `routes?` | `Readonly<Record<string, PluginRoute<PluginContext & D>>> \| undefined` |  |
| `onStart?` | `(app: RunningApp): unknown` |  |
| `onStop?` | `(app: RunningApp): unknown` |  |
| `build?` | `PluginBuild \| undefined` |  |
| `validate?` | `(config: Readonly<Record<string, unknown>>): Findings` |  |
| `rust?` | `PluginRust \| false \| undefined` |  |

### `PluginSpec`

What `definePlugin()` takes.

| Member | Type | What it is |
| --- | --- | --- |
| `name` | `N` | The plugin's name: its key in `rules`, and how messages name it. Letters, digits and `_`, and not a built-in rule key (`cache`, `rateLimit`, …). |
| `rules?` | `S` | The schema of its key in `rules` (`s.object({ required: s.boolean() })`): typed and checked at every level. |
| `derive?` | `(ctx: PluginContext) => D \| Promise<D>` | Values put on `ctx` for everything inside the plugin (`ctx.tenant`), typed. Runs before its `before`. |
| `before?` | `(ctx: PluginContext & D, rule: RuleOf<S> \| undefined) => PluginBeforeResult` | Runs after routing, before what is inside it: the effective value of its rule for this request is `rule` (`undefined` when no level sets it). Returns nothing to go on, a `Response` or `error()` to answer, or `{ locals }`. |
| `after?` | `(input: { ctx: PluginContext & D; response: Response; rule: RuleOf<S> \| undefined; }) => PluginAfterResult` | Runs on the response, plugins last first: may return another. |
| `routes?` | `Readonly<Record<string, PluginRoute<PluginContext & D>>>` | Routes the plugin serves, by URL pattern (`'/_tenant/[id]'`): one handler (`GET`), or handlers by method. |
| `onStart?` | `(app: RunningApp) => unknown` | Runs before the server accepts connections, in the list's order; a throw stops the start. |
| `onStop?` | `(app: RunningApp) => unknown` | Runs after the server stops accepting, in reverse order, within `server.shutdown.timeout`. |
| `build?` | `PluginBuild` | Build steps: files to emit. |
| `validate?` | `(config: Readonly<Record<string, unknown>>) => Findings` | Checks the config as written (`fyrqo.config.ts`) when it is read: returned messages are warnings; a throw stops the build or the dev server with its message. |
| `rust?` | `PluginRust \| false` | Its Rust half, with the same hooks. Without one, the Rust server runs without the plugin: a Rust build warns, and stops when the plugin has a `before`. `false` says that this is meant. |

### `PluginRoute`

A plugin's route: one handler (`GET` and `HEAD`), or handlers by method.

```ts
type PluginRoute<C> = PluginHandler<C> | Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS', PluginHandler<C>>>
```

### `PluginBuild`

A plugin's build steps (`fyrqo build`, and `fyrqo dev`'s builds).

| Member | Type | What it is |
| --- | --- | --- |
| `files?` | `(info: PluginBuildInfo) => Record<string, string \| Uint8Array> \| Promise<Record<string, string \| Uint8Array>>` | Files to write into the client output, by path under it (`'.well-known/tenant.json'`): served as static files on both runtimes. |

### `PluginBuildInfo`

What a plugin's build step is told.

| Member | Type | What it is |
| --- | --- | --- |
| `root` | `string` | The app's root folder. |
| `runtime` | `'ts' \| 'rust'` | The runtime this build is for. |
| `dev` | `boolean` | `fyrqo dev`'s builds. |

### `PluginRust`

A plugin's Rust half, for the Rust runtime: a `#[fyrqo::plugin]` function by path (`'my_crate::tenant'`) in a crate
the build links, and the options it is made with (JSON). A Rust build stops when only the TypeScript half has a
`before`.

| Member | Type | What it is |
| --- | --- | --- |
| `plugin` | `string` |  |
| `options?` | `unknown` |  |

### `RunningApp`

The app as `onStart` and `onStop` see it: the host's environment and the app's stores.

| Member | Type | What it is |
| --- | --- | --- |
| `env` | `Readonly<Record<string, unknown>>` | The host's environment bindings (`process.env` on a server, a Worker's `env`). |

### `Rules`

The rules of a path, a layout, a route or a method: the built-in keys, and each installed plugin's own key (RFC 0031
§1, typed by `fyrqo sync`). `null` turns a key off.

```ts
type Rules = [keyof PluginRules] extends [never] ? BuiltinRules : BuiltinRules & PluginRules
```

<!-- api:end -->
