# RFC 0031: Plugins, services, and the server: everything opt-in

- Start date: 2026-12-15
- Author(s): axxra
- Status: implemented (2026-12-18)
- Tracking issue:

## Implementation scope

A named service can share the app's source tree and specify its options inline. An entry
file is optional. Root defaults, optional start file and inline settings apply in that order.
`defaultService`, the terminal picker and explicit bounded parallelism select deployments without
changing their runtime model. See [named apps](../guide/services.md).

## Summary

Fyrqo's server answers a request with whatever the route returns:
- a page Fyrqo renders (prerendered, rendered per request, revalidated, or client-only);
- or any `Response` the app builds.

Around that core, every capability is a **plugin** the app imports and lists: CORS, rate limits, caching,
compression, ETags, security headers, sessions, OpenAPI, the API reference page, health, metrics, telemetry, logs and
the transports. Fyrqo's own plugins use the same API as anyone else's. A plugin that isn't listed is not in the server
bundle or the Rust binary.

Several APIs run from one repository as **services**. Each service has its own start file, port, host, TLS, plugins,
hooks and runtime, and each can be launched on its own.

TLS is off unless it's turned on. Turned on without certificate files, it uses a self-signed certificate.

The server gains what enterprise deployments expect:
- mutual TLS;
- several listen addresses and Unix sockets;
- a separate admin port;
- PROXY protocol v2;
- lifecycle hooks;
- body codecs.

The API reference page stays Fyrqo's own. It gains nested groups, a lifecycle status with dates, versions, live
environments, and every fact the server already knows about an operation.

## Motivation

Fyrqo grew its server features as config keys, and a few are on by default: compression, `ETag`, two security
headers, and HTTP/3 with TLS. Fastify, Hono and Elysia turn each of these on only when the app asks, through a plugin
or middleware. Next.js and SvelteKit turn on some of them.

The project's rule is that the app decides. Nothing calls out, picks a vendor or changes behaviour unless the app set
it. A plugin model makes that true by construction: what isn't imported isn't there.

Apps also run more than one API. The route lists (RFC 0028 §5) choose what one deployment serves, but there is no way
to give each API its own entry, port and host. RFC 0019 §3 designed `services`; this RFC settles its shape.

The API reference page today groups only by tag or path. It shows no lifecycle status, dates, versions,
environments, rate limits or webhooks.

## Decisions (the user, 2026-12-15)

1. Built-ins become plugins on the public plugin API (option B).
2. Compression, `ETag`, `X-Content-Type-Options` and `Referrer-Policy`, and HTTP/3 become opt-in.
   - Refusing cross-site form posts stays on by default, as in SvelteKit and Next.js, with an off switch.
   - Body-size and time limits stay, as every server has them, and are all configurable.
3. A service is a start file that exports `defineService()`, listed in the config with its port and host.
4. The API reference page is Fyrqo's own. There is no Swagger UI or Scalar.
5. TLS when turned on without certificate files is self-signed.

## Detailed design

### 1. Plugins

```ts
// fyrqo.config.ts
import { cors, rateLimit, compression, openapi, apiDocs } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [cors({ origin: ['https://app.example.com'] }), rateLimit({ store: 'kv' }), compression(), openapi(), apiDocs()],
})
```

```ts
// a plugin of the app's own, or a published one
import { definePlugin } from 'fyrqo/server'

export const tenant = definePlugin({
  name: 'tenant',
  rules: s.object({ required: s.boolean() }), // a typed key in `rules`, at every level
  derive: async (ctx) => ({ tenant: await lookup(ctx.request.headers.get('host')) }), // typed `ctx.tenant`
  before: async (ctx, rule) => {
    if (rule?.required && !ctx.tenant) throw error(404)
  },
  after: (ctx, response) => response,
  routes: { '/_tenant/info': (ctx) => json(ctx.tenant) },
  onStart: async (app) => {},
  onStop: async (app) => {},
})
```

- **What a plugin can add:**
  - `before` and `after` hooks;
  - `derive`: typed values on `ctx`, as Elysia's `derive` and Fastify's `decorate` do;
  - a key in `rules`, with its schema;
  - routes;
  - `onStart` and `onStop`;
  - build steps (`build: { … }`: files to emit, assets);
  - config validation.

  A plugin is a value, so its options are typed by its factory.
- **Order:** `plugins` run in array order. `before` hooks and `derive` run first to last, and `after` hooks run last
  to first, the way middleware nests. App hooks (`src/hooks.ts`), layouts, routes and methods run inside the plugins,
  with the precedence RFC 0019 §6 defines.
- **Where plugins apply:** app-wide in the config, per service (§3), and through their `rules` key per path, layout,
  route or method (RFC 0019 §7). A plugin's rule key is typed only when the plugin is installed.
- **Plugin rules are route rules:** a plugin's key is a key of the same `rules`, at the same four levels (the config
  by path, layouts, the page or endpoint, the method; a page's `action` for a POST to it) with the same precedence:
  the most specific level that sets it wins, and `null` turns the plugin's hooks off there. Both runtimes take it
  resolved with the built-in keys (`RouteRules.plugins`, with its source in `from`), so neither works precedence out
  on its own, and `fyrqo routes` shows it. A key in the config's path rules must name a listed plugin; a plugin may
  not take a built-in key's name. The page `action` level applies to the built-in keys too.
- **Where plugins enter:** just before the app's hooks and the guards. What refuses a request on its URL and headers alone answers first:
  the trailing-slash 308, `handle`, the search 400, the locale redirect, the rate limit's 429, the missing
  credential's 401 (`api.securityCheck`), the cross-site form's 403 and the body limit's 413. A refused request runs
  no plugin code; the app's `after` hooks still see it. The plugins' `after` runs outermost on any answer of a request
  they entered, with the operation's `Deprecation`/`Sunset` headers, a `timeout`'s 504 or an error page. An endpoint
  picked by its `Api-Version` header runs with its version's route rules.
- **Types:** `fyrqo sync` writes `.fyrqo/types/plugins.d.ts`, which extends `RequestContext` with every installed
  plugin's `derive` result and `Rules` with its rule keys. A plugin that isn't installed adds nothing to the types.
- **Both runtimes:** each built-in plugin has a Rust half in the `fyrqo` crate behind a Cargo feature, enabled only
  when the plugin is listed. A published plugin can ship a crate (`#[fyrqo::plugin]`). One without a crate runs on
  the TypeScript runtime only, and a Rust build warns, naming it. A Rust build compares the hooks of the two halves: it
  stops when only the TypeScript half can refuse a request, and warns about any other hook the Rust half does not have.
  Parity tests cover every built-in.
- **Built-ins (`fyrqo/plugins`):**
  - `cors`, `rateLimit`, `cache` (the server response cache and CDN purge), `compression`, `etag`;
  - `securityHeaders` (everything `security` holds today, including `preset: 'strict'`);
  - `sessions`, `idempotency`, `openapi`, `apiDocs`;
  - `health`, `metrics`, `profile`, `telemetry`, `logs`, `requestId`;
  - the transports of §8.
- **Migration:** the config keys these replace (`backend.cors`, `security`, `server.compression`, `app.etag`,
  `server.health`, …) keep working until 1.0. Each one prints a warning naming the plugin that replaces it and the
  one line to write. `fyrqo doctor` lists them.
- **Where a built-in runs:** at its own place in the request, where the feature answered before it was a plugin:
  the CORS preflight before `handle`, the `429` before the `401`, the cross-site `403` and the `413`, the headers,
  the CDN tag and the `ETag` on the finished answer, compression in the server. Only Fyrqo's code runs there:
  - a built-in carries options (JSON), never code. The build puts them where the old key put them, so both runtimes
    read the same options, and adds the built-in's code (the handler's part, the Cargo feature) only when it is used;
  - `definePlugin()` refuses the built-ins' names, and a value in `plugins` with one of them and anything besides
    `options` is a config error;
  - the plugins of the list keep their one place, after the `413` and before the guards, so none runs before the
    rate limit or the credential check, whatever its place in the list.

  A route's `rules.rateLimit` on a server built without the rate limiter refuses the request with an error, never
  lets it through. With both the plugin and its old key, the plugin's options win, with a warning.

### 2. Defaults

| Behaviour | Before | Now |
| --- | --- | --- |
| Compression | on | the `compression()` plugin |
| `ETag` on pages and `json()` | on | the `etag()` plugin |
| `X-Content-Type-Options`, `Referrer-Policy` | sent | the `securityHeaders()` plugin |
| HTTP/3 when TLS is on | on | `tls: { http3: true }` |
| Cross-site form posts | refused | refused; `csrf: false` turns it off |
| Trailing slash | 308 from `/about/` to `/about`, no switch | unchanged by default; `trailingSlash: 'always'` redirects the other way, `'ignore'` serves both with a canonical link without the slash |
| Body limit, header and request timeouts | 10 MB, 30 s, 60 s | unchanged, configurable |

Each change is in the changeset with the one line that brings the old behaviour back.

### 3. Services

```ts
// fyrqo.config.ts
services: {
  web:     { entry: 'src/server.ts' },
  billing: { entry: 'services/billing/server.ts', port: 3001, host: '127.0.0.1', tls: true },
  search:  { entry: 'services/search/server.ts', port: 3002, runtime: 'rust', routes: { exclude: ['/internal'] } },
}

// services/billing/server.ts
import { defineService } from 'fyrqo/server'
export default defineService({ routes: './routes', plugins: [cors(), rateLimit()], hooks: './hooks.ts' })
```

- **A service is its start file.** `defineService()` names its routes folder, plugins, hooks and anything else a
  single app has.
- **Where each value comes from:**
  - in the config: port, host, TLS, runtime, route lists and environment;
  - at deploy time: `--port`, `--host` and the environment variables (RFC 0028 §5), which win over the config.
- **Without `services`:** an app is one service, as today.
- **Running:**
  - `fyrqo dev` starts every service. Each gets its own port, or one port with a prefix per service, or one port
    routed by `Host` (§4).
  - `fyrqo build` writes `dist/<service>/`, each deployable alone; `fyrqo build billing` builds one.
  - `fyrqo start billing` runs one.
  - `import { start } from 'fyrqo/serve'` launches a service from the app's own code.
- **Isolation:** a service may import shared code and other services' types, never their runtime code. The check
  is the app's choice: `isolation: 'error' | 'warn' | 'off'`, `warn` by default. It names the import chain.
- **Typed calls between services:** `fyrqo sync` writes one type per service.
  `createClient<Services['billing']>({ baseUrl })` is typed from the same schemas the service validates with.
- **Runtime selection** stays on each service. [RFC 0030](0030-language-targets.md) limits future server targets.

### 4. Listening, TLS and the admin port

```ts
server: {
  listen: ['0.0.0.0:3000', '[::]:3000', 'unix:/run/app.sock'],  // or port + host, as today
  tls: true,                                                     // self-signed; or { cert, key }, files or PEM
  // tls: { cert, key, clientCa: './ca.pem', clientCert: 'require' | 'request', http3: true, reload: 60 },
  admin: { port: 9090, host: '127.0.0.1' },                      // health, metrics, profiles move here
  proxyProtocol: true,                                           // PROXY v1/v2 from an L4 load balancer
}
```

- **Self-signed TLS:** `tls: true` without files makes a key pair and a certificate. The certificate covers
  `localhost`, the host names and the listen addresses. It's kept in `.fyrqo/tls/` so it stays the same across
  restarts. Production starts with a warning that clients won't trust it.
  - Rust: `rcgen`.
  - TypeScript: Web Crypto plus a small DER writer in the CLI. There is no new runtime dependency.
- **Mutual TLS:**
  - `clientCa` with `clientCert: 'require'` refuses connections without a certificate signed by that CA;
    `'request'` asks but doesn't require one.
  - The verified certificate's subject, SANs and fingerprint are on `ctx.tls.peer`.
  - Both runtimes.
- **Several addresses:** `listen` takes several addresses, including IPv6 and Unix sockets (where the host has them;
  a warning names an address the host can't open).
- **Admin port:** with `admin`, the health, readiness, metrics and profile endpoints are served there only, never
  on the public port.
- **Host routing:** services sharing a port can be chosen by `Host` (`services.billing.hosts: ['billing.example.com']`).
- **PROXY protocol:** v1 and v2 headers give `ctx.clientAddress` the real client. A connection without one is
  refused when it's on.

### 5. Lifecycle hooks

- `onStart` and `onStop` exist in `src/hooks.ts`, in a service's hooks, and in plugins.
- `onStart` runs once every listener of §4 is open (each address, TLS with its certificates, HTTP/3, the admin port),
  before the server answers requests: those that arrive meanwhile wait, and readiness says `starting`. A failure
  closes the listeners and stops the start with the error. Jobs start after it. Each worker process runs its own.
- `onStop` runs when the server stops: it stops accepting, the open requests drain, `onStop` runs in reverse order,
  and the connections still open are closed, all within `server.shutdown.timeout`.
- Hosts without a start (Workers, functions) run `onStart` on the first request, never in a Worker's global scope.
- Both runtimes.

### 6. Body codecs

- **Built in:** JSON, form data, `text/*` and bytes, as today.
- **`codecs`:** takes more, as `{ type, decode, encode }`. A body or response is decoded and encoded by its
  `Content-Type` and `Accept`.
- **Packaging:** Fyrqo ships the interface and a conformance suite (`fyrqo/test/drivers`). MessagePack, CBOR and XML
  codecs are the app's or a package's. The Protocol Buffers codec comes with gRPC (§8).
- **Rust:** a codec trait. Codecs without a Rust half run on the TypeScript runtime only, and a Rust build warns.
- **Order:** decoding comes after everything that refuses a request on its headers: 308, 429, 401, the CSRF 403,
  413, then the plugins, the guards and the hooks. A decode error answers 400 (415 for a type no one reads) where a
  JSON parse error would, so a caller with no credential gets the 401 whatever its body.
- **`bodyLimit`** counts the bytes received, before decoding. A codec never reads past the limit, and the answer is
  the 413.
- **Plugins** run before the decode: `derive` and `before` see the request as sent. Their `after` sees the encoded
  answer.
- **ETags and compression** apply to the encoded answer: with `app.etag` the tag is over the encoded body (by its
  bytes when it isn't UTF-8), and compression wraps it when `compression.types` names its type. `406` when `Accept`
  names nothing the app writes. No default type.
- **Versions:** codecs are the app's, so an endpoint picked by `Api-Version` uses them, with its own schema.
- **The response cache** keeps one copy of an endpoint per type `Accept` picks (`Vary: Accept`); an `Accept` that
  picks none is answered alone. Without codecs the keys are as before. Every `after` hook, a `route()`'s own
  included, sees the encoded answer.
- **The document** lists the codecs' types beside JSON for request bodies and JSON responses, and the reference page
  shows them.

### 7. The API reference page

The page renders any OpenAPI document. Fyrqo's extra facts travel as `x-fyrqo-*` fields, so the page works for other
services' documents too (RFC 0019 `clients`).

- **Groups:**
  - `group: 'Billing/Invoices'` in `route()`, or `export const docs = { group, order, description, hidden }` in a
    route or layout file. A layout's covers everything below it, as `rules` does.
  - Nested to any depth, each group with an order, a description and collapsing.
  - Without any, groups come from the route folders, or from tags.
- **Lifecycle:**
  - Each operation and group has `status: 'live' | 'beta' | 'experimental' | 'deprecated' | 'retired'`, plus
    deprecated-since and sunset dates, with the time left, and `successor`, a link to the replacement.
  - Dates come from the same `deprecated` and `sunset` the server sends as headers (RFC 9745, RFC 8594), so the page
    and the headers can't disagree.
  - There are badges, a banner on deprecated operations, and a filter by status.
- **Versions:**
  - A switcher across path versions (`/v1`, `/v2`) and header versions (`api.version`).
  - A changelog between versions from `fyrqo api diff`, with breaking changes marked.
- **Live environments:**
  - An environment switcher from `servers`.
  - "Try it" against the chosen one, with credentials for the declared security schemes, entered once.
  - A request builder from the schema, and the real response with status, headers and timing.
- **Per operation:**
  - parameters, body and responses from the schema, with examples;
  - code samples: curl, `fetch` and the typed client;
  - rate limits and cache from route rules, and the required security;
  - a permalink.
- **The whole page:**
  - webhooks, schemas with links, and search across everything;
  - a service switcher when there are several services;
  - light and dark modes, and a static export.
- **Scripts:** only search, "Try it" and the switchers. Everything else is server-rendered HTML.
- **Styling:** Fyrqo's own markup and CSS, styled through `apiDocs({ theme })`, with no UI dependency.

### 8. Transports

These come under RFC 0028, each a plugin:
- HTTP/3 on TypeScript hosts that offer it;
- WebTransport;
- gRPC and Connect from contracts;
- a server-side WebRTC peer on the Rust runtime.

WebSocket and SSE channels stay as they are, under `channels/`.

### 9. Checks to run

- A client that disconnects aborts the handler's `ctx.signal`, and outbound calls made with it, on both runtimes.
  This needs a test, and a fix if it's missing.
- Outbound `fetch` retries only when the app asks (`retry`), never by default.

## What stays the app's own

Fyrqo provides mechanisms, never policy:
- roles and permissions;
- multi-tenancy;
- feature flags;
- GraphQL;
- how a credential is verified.

The docs show how each fits the plugin API.

## Cost

- **A migration:** the old config keys warn until 1.0.
- **A plugin's Rust half:** every built-in needs one, with parity tests.
- **Bundle size:** the server bundle loses every unused feature; the client bundle doesn't change.

## Implementation plan

1. The plugin API on both runtimes: `definePlugin`, order, `derive`, rule keys, routes, lifecycle, types from
   `fyrqo sync`, a Rust trait, and a conformance test.
2. The defaults of §2, and the `csrf` switch.
3. Built-ins moved onto the plugin API, one area at a time, with the migration warnings.
4. Listening and TLS (§4): self-signed, mutual TLS, `listen`, the admin port, PROXY protocol.
5. Lifecycle hooks (§5).
6. Services (§3).
7. The API reference page (§7).
8. Body codecs (§6).
9. The checks of §9.
10. The transports of §8, under RFC 0028.

Each step lands on both runtimes, with:
- docs;
- a type test for every new export;
- parity cases;
- a changeset.

## Unresolved questions

None. The decisions are the user's, of 2026-12-15.
