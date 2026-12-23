# RFC 0019: Complete APIs, and end-to-end types in every topology

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-18; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Fyrqo's endpoints become a complete API platform, typed from the handler to every caller, however the app is laid
out:
1. **one app**, with pages and API on one domain, under any folder name;
2. **one app deployed as two**, the API on its own domain (API mode);
3. **several isolated APIs in one repository**, each built, run, deployed and scaled on its own;
4. **separate repositories**, or services in other languages.

The same rule holds in all four: the server's schemas are the contract, and every caller's types come from it,
with nothing written twice. Nothing about URLs or folder names is hardcoded.

## Motivation

What exists today:
- **Endpoints and schemas:** `+server.ts` endpoints anywhere under `src/routes`, and `route()` schemas that
  validate requests and give RFC 9457 problems.
- **Docs and client:** an OpenAPI 3.2 document, a reference page, and a typed client (`fyrqo/client`) that takes
  route ids or OpenAPI paths.
- **Deployment:** API mode (`mode: 'api'`, chosen at start), CORS, and typed realtime channels.
- **Both runtimes.**

Gaps:

| Need | Today |
| --- | --- |
| Endpoints under any prefix, nothing assumed | Endpoints follow folders, but i18n hardcodes `/api` as a path it never localizes (`I18N_UNLOCALIZED` in `defaults.ts`): an API under `/v1` gets localized links |
| Several isolated APIs in one repository | One project is one deployable. Several projects work as workspaces, but nothing shares types between them or stops one from importing another's code |
| A typed client for an API in another repository | `fyrqo/client` types only the current project's API |
| Breaking-change detection | None: a removed field reaches callers at run time |
| Typed errors | A problem response throws `ApiError`, whose `problem` isn't typed per status |
| File uploads | Multipart bodies are parsed, but there's no `s.file()` with size and type limits, and no upload in the client |
| Downloads | No `Range` requests or resumable downloads |
| Auth in the contract | No `security` per route in the document, and no client auth hook |
| Versioning and retirement | `deprecated` is in the document, but no `Deprecation` / `Sunset` headers (RFC 9745, RFC 8594) |
| Pagination | Written by hand per endpoint |
| Webhooks | No signing or verification, and no `webhooks` in the document |
| Response validation | Only requests are checked; a handler returning the wrong shape isn't caught |
| Testing | No in-process typed test client |

## Detailed design

### 1. One app, any layout

- URLs come from folders, as today: `src/routes/api/…`, `src/routes/v1/…` and `src/routes/(internal)/…` are all
  valid. There is no `/api` in Fyrqo's code.
- **Fix:** the i18n list of paths that aren't localized is computed from the build: route folders that hold
  endpoints only (no pages) are never localized. `i18n.unlocalized` adds more. `/_fyrqo` stays: it's Fyrqo's own
  prefix.
- `api.base` (optional, default none) mounts every endpoint under a prefix without moving files. That suits an app
  whose folders shouldn't change when the API moves from `example.com/api` to `api.example.com`. The document, the
  client types and both runtimes follow it.
- App mode serves pages and endpoints on one domain. API mode serves only endpoints, from the same build. Both
  already exist.

### 2. One contract, defined once, imported everywhere

Types for every part of a request and response come from one place, which can be used two ways.

**Route first:** the schemas sit in the route, as today, and types are read from it by route id. These are new
helpers in `fyrqo/client`, taking a route id or an OpenAPI path:

```ts
import type { Body, ErrorOf, Params, Query, RequestOf, ResponseOf } from 'fyrqo/client'

type P = Params<'/api/users/[id]'>                 // { id: string }
type Q = Query<'/api/users/[id]', 'GET'>           // { limit?: number }
type B = Body<'/api/users', 'POST'>                // the validated body
type R = ResponseOf<'/api/users/[id]', 'GET'>      // the 200 body (or ResponseOf<…, 201>)
type E = ErrorOf<'/api/users/[id]', 'GET'>         // { status: 404; problem: NotFound } | …
type All = RequestOf<'/api/users/[id]', 'GET'>     // { params; query; body; headers }
```

**Contract first:** a contract module is the single source, and the server implements it:

```ts
// src/contracts/users.ts (any folder; it holds only schemas, so it's safe to import anywhere)
import { contract, Problem, s, type Infer } from 'fyrqo/openapi'

export const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')
export type User = Infer<typeof User>

export const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]',
  params: s.object({ id: s.string().uuid() }),
  query: s.object({ limit: s.integer().min(1).max(50).default(10) }),
  responses: { 200: User, 404: Problem },
})

// src/routes/api/users/[id]/+server.ts
export const GET = implement(getUser, async (ctx, { params, query }) => json(await findUser(params.id)))
// a response that doesn't match User is a type error. A contract path that differs from the file's route is a
// build error.

// an island, a test, another service
import type { getUser } from '~/contracts/users'
const user = await api.call(getUser, { params: { id } }) // typed; `import type` adds 0 bytes
type Res = ResponseOf<typeof getUser>
```

- **Pages and the API share one set of helpers.** Pages already have `PageProps<'/blog/[slug]'>`, `LayoutProps`,
  `RouteParams`, `SearchParams` and `RequestContext<R>`. `LoaderData` and `ActionData` take a module type today;
  they'll also take a route id (`LoaderData<'/blog/[slug]'>`, `ActionData<'/cart'>`), like the API helpers. A form
  action can `implement` a contract too: its body is validated and its field errors are typed for the form.
- **Typed forms:** a page `action` that implements a contract gives its form typed values and typed field errors
  (`form.errors.email`), from the same schema. The form posts and shows its errors without JavaScript. Client
  navigation only enhances it.
- **The same helpers** take a contract, a route id or an OpenAPI path, and a service's types (`ResponseOf<Services['billing'],
  '/invoices/[id]', 'GET'>`).
- **The schemas can come from any source** (RFC 0021): a contract can use Zod, TypeBox or ORM-generated schemas.
- **Contracts are what gets shared** between services in one repository, and published in the contract package
  (`--contract`) for other repositories.
- **Rust:** contracts compile to Rust types and validators through the spec, as route schemas do. Rust-first types
  keep using `#[derive(fyrqo::Data)]`.
- **Safe to import:** a contract module that imports server-only code fails the build (RFC 0015). Importing one
  into an island for its types costs nothing. Importing it to validate in the browser ships only the compiled
  validator.

### 3. Several isolated APIs in one repository

```ts
// fyrqo.config.ts
export default defineConfig({
  services: {
    web: { routes: 'src/routes' },                                // pages and their endpoints
    billing: { routes: 'services/billing', mode: 'api' },
    search: { routes: 'services/search', mode: 'api', runtime: 'rust', adapter: cloudflare() },
  },
})
```

- **Folders:** each service has its own routes folder (any name), mode, runtime, adapter, hooks and environment
  variables (RFC 0015).
- **Build and run:**
  - `fyrqo build` writes `dist/<service>/`, each deployable on its own.
  - `fyrqo build --service billing` builds one.
  - `fyrqo dev` runs them all. Each service gets its own port, or they share one port with a prefix per service, as
    you choose.
- **Isolation, enforced by the build:**
  - a service may import shared code (`src/lib`, a workspace package) and other services' **types**, never their
    runtime code;
  - a runtime import across services fails the build and shows the import chain, the same check as RFC 0015;
  - so each service can be split into its own repository later without code changes.
- **Typed calls between services:**

  ```ts
  import { createClient } from 'fyrqo/client'
  import type { Services } from 'fyrqo/client' // extended by `fyrqo sync`

  const billing = createClient<Services['billing']>({ baseUrl: env.BILLING_URL })
  const invoice = await billing.get('/invoices/[id]', { params: { id } })
  ```

  `fyrqo sync` writes one type per service from its routes and schemas. That's a type-only import: the generated
  module holds no code.
- **Without `services`:** a single app keeps working as it does today. `services` is opt-in.

### 4. Separate repositories and other languages

The OpenAPI document is the contract.
- **Publishing the contract:** `fyrqo build` writes it (`/openapi.json`, as today). `fyrqo build --contract` also
  writes `dist/contract/`, a package with the document and its generated types, ready for a private registry.
- **Consuming it:**

  ```ts
  // fyrqo.config.ts
  clients: {
    billing: { openapi: 'https://billing.internal/openapi.json' }, // or a file, or a package: '@acme/billing-contract'
  }
  ```

  - `fyrqo sync` fetches or reads each document and writes `.fyrqo/types/clients/<name>.d.ts`.
  - `createClient<Clients['billing']>()` is then typed.
  - A URL is fetched only by `fyrqo sync`, never at build or run time. The result is committed (or cached), so
    builds stay offline and reproducible.
- **Any OpenAPI 3.x API works**, whether it's written in Fyrqo, Go, Java or something else, and so do Fyrqo APIs
  called from other languages: their own OpenAPI generators read the same document.
- **Breaking changes:** `fyrqo api diff <old> <new>` reports changes as breaking or not, for example a removed
  endpoint or field, a narrower type, a field made required, or a changed status. `--fail-on breaking` makes it a CI
  gate. It compares the document from `main` with the PR's, in a few lines of workflow that the docs give.
- **Versions:** path versions (`/v1`, `/v2` folders) or a header (`api.version: { header: 'Api-Version' }`).
  `route({ deprecated: true, sunset: '2027-06-30' })` sends the `Deprecation` and `Sunset` headers, marks the
  document, and makes the typed client warn in development.

### Several repositories you own: a contracts package (recommended)

When every repository is yours, the contracts live in their own small package. That package is the single source
for every repository:

```
acme-contracts/          # a package of its own (repository or workspace): schemas and contracts only
  src/users.ts           # export const User = s.object(…); export const getUser = contract({ … })
  package.json           # "name": "@acme/contracts", peer dependency: fyrqo (or zod, typebox…)

acme-api/                # implements them:  export const GET = implement(getUser, handler)
acme-web/                # calls them:       api.call(getUser, { params })
acme-billing/            # calls them too, and may own contracts of its own in the same package
```

- **Semver for the package:** a breaking contract change is a major version. In the contracts repository,
  `fyrqo api diff` checks every PR against the last release and fails if a breaking change isn't released as a
  major.
- **The API proves it implements them:** `fyrqo build` in the API repository can be told the contracts it must
  serve (`api.implements: ['@acme/contracts']`). A missing or mismatched contract is a build error.
- **Callers check the deployed API:** `fyrqo api verify <url> --contracts @acme/contracts` compares a running
  service's `/openapi.json` with the contracts the caller was built against, so version drift between deployments
  shows up in CI or at deploy time, not in production.
- **Other languages:** the contracts package also builds an OpenAPI document, so a Go or Python service is a
  caller or implementer too, through its own generators.

**The other way:** the API's build is the source (`--contract`, or its `/openapi.json`), and callers generate
their types from it with `clients`. Use it when another team owns the API, the API isn't written in Fyrqo, or the
deployed API should be the truth. Both ways use the same helpers (`ResponseOf`, `api.call`…).

### 5. A complete API, in every topology

**Contract:**
- `route({ security: ['bearer'] })` with `api.security: { bearer: { type: 'http', scheme: 'bearer' } }`: in the
  document, enforced by the guard (RFC 0018), and sent by the client's auth hook.
- **Typed errors:**
  - `responses: { 404: NotFound, 409: Conflict }` types each problem body;
  - `client.get(…, { throw: false })` returns a union you can switch on (`{ ok: true, data } | { ok: false, status, problem }`);
  - the default stays: throwing `ApiError`, now typed.
- **Response validation:** in development and tests, a handler's response is checked against its schema, and a
  mismatch is an error naming the field. Production skips it unless `api.validateResponses` is on.

**Data:**
- **Uploads:**
  - `s.file({ maxBytes, types: ['image/png', …] })` in a multipart body validates size and type before the
    handler, streaming, without loading the whole file;
  - the client sends `File`/`Blob` values as multipart automatically;
  - the limits come from `serve`'s body limits.
- **Downloads:** `file(response, { range: true })` answers `Range` requests (206), with `ETag` and
  `Last-Modified`, on both runtimes.
- **Pagination:** `s.page(Item)` and `paginate({ cursor, limit })`. They're cursor-based, add a `Link` header and
  a typed `next`, and `client.pages('/items')` is an async iterator over them.
- **Streaming responses:** a typed SSE response (`responses: { 200: s.stream(Event) }`) that the client reads as
  an async iterator.

**Operations** (from RFC 0018): rate limits, idempotency keys, request ids, logs and tracing apply to endpoints in
every topology, and are shown in the document (`RateLimit` headers, `Idempotency-Key`).

**Webhooks:**
- Outgoing: `sign(payload, secret)` follows the Standard Webhooks specification.
- Incoming: `verifyWebhook(request, secret)` checks the signature, a timestamp window and replays.
- `api.webhooks` lists outgoing events in the document's `webhooks` section, typed.

**Client:**
- per-call `signal` (exists), plus `timeout` and `retry` (only for idempotent methods, or calls with an idempotency
  key), with backoff;
- `onRequest` / `onResponse` hooks (auth tokens, tracing headers);
- it works in islands, on the server (a service calling another), in Tauri and in Node scripts;
- size: it's in `fyrqo/client`, tree-shaken, and its budget is measured (RFC 0017).

**Testing:**
- `testClient(service)` calls handlers in-process, with the full types and the real hooks, guards and validation,
  without a network or a port.
- The same calls also run over HTTP against `fyrqo preview`, so a test can cover both.

**Realtime:** channels are typed the same way across services and repositories. Their contract goes in an AsyncAPI
document (on the roadmap), and `clients` accepts AsyncAPI documents for typed `connect()`.

### 6. Before and after hooks, global or per route

Today there is one `handle` in `src/hooks.ts`:
- it runs before routing, so it has no route params;
- `locals` is untyped (`locals.user as User`);
- nothing per route;
- no supported way to run work after the response is sent.

`handle` stays, and hooks are added around it:

```ts
// src/hooks.ts: global, for every request
export const before = [requestId, session]   // run in order
export const after = [securityHeaders, background(audit)]

// src/routes/admin/+layout.tsx: everything under /admin
export const before = [requireRole('admin')]

// src/routes/orders/+server.ts: one route, or one method
export const before = [signedIn, rateLimit({ limit: 10, window: '1m' })]
export const POST = route(
  { body: Order, before: [checkStock], after: [background(sendConfirmation)] },
  async (ctx, { body }) => json(await createOrder(ctx.locals.user, body), { status: 201 }),
)
```

- **Order:**
  1. global `before`;
  2. layout `before`, from the outermost layout in;
  3. the route's `before`;
  4. schema validation;
  5. the method's `before`;
  6. the handler;
  7. then the `after` hooks in the opposite order.

  Routing runs first, so every hook has `ctx.route.id` and typed `ctx.params`. A method's `before` also gets the
  validated, typed input.
- **What a `before` can do:**
  - continue (return nothing);
  - answer itself (return a `Response`);
  - stop with `throw error(…)` or `throw redirect(…)`;
  - add to `locals` by returning `{ locals: { user } }`.

  Those additions are typed for everything after it, so `ctx.locals.user` needs no cast.
- **What an `after` can do:** it gets `{ ctx, response }`. Awaited by default, it can read or replace the response
  (headers, logging the status).
- **Fire and forget:** `background(fn)` runs after the response has been sent and never delays it, and
  `ctx.defer(promise)` does the same from inside a handler. They are the user's choice per hook. They use the
  host's `waitUntil` on Workers, Vercel and Netlify. On Bun, Node, Deno and Rust they're tracked tasks:
  - bounded (RFC 0017);
  - finished before a graceful shutdown completes;
  - failures go to `handleError` (RFC 0018).
- **Reusable:** a hook is a plain function, `(ctx) => …`. `sequence(a, b)` combines hooks, and a package can
  export ready-made ones. The guards, rate limits and idempotency of RFC 0018 are hooks like these.
- **Where they apply:** hooks run for pages (around loaders and actions), endpoints and channel connections, and
  `mode: 'api'` uses the same files. Prerendered pages run them at build time only, as `handle` does today.
- **Both runtimes:** hooks written in portable TS compile to Rust like handlers. In a Rust crate they're
  `#[fyrqo::before]` and `#[fyrqo::after]`.

### 7. Route rules: cache, rate limits, headers and limits, global or per route

Today:
- headers are set by path in the config (`headers`) or per request (`setHeader`);
- a page sets its `Cache-Control` with `export const cache = '…'`;
- ISR, ETag and 304 are built in;
- rate limits are planned (RFC 0018).

These become one model, with the same keys at every level:

```ts
// fyrqo.config.ts: global and by path ('**' matches any depth)
rules: {
  '/**':          { headers: { 'X-Robots-Tag': 'noindex' } },
  '/api/**':      { rateLimit: { limit: 100, window: '1m', key: 'ip' }, cache: { noStore: true } },
  '/blog/**':     { cache: { public: true, sMaxAge: '5m', staleWhileRevalidate: '1d', tags: ['blog'] } },
  '/uploads/**':  { bodyLimit: '50mb', timeout: '2m' },
}

// any +layout.tsx, +page.tsx or +server.ts: for that route (a layout covers everything below it)
export const rules = { cache: { private: true, maxAge: '1m' }, rateLimit: { limit: 5, window: '1m', key: 'user' } }

// one method
export const POST = route({ body: Order, rules: { rateLimit: { limit: 10, window: '1m' } } }, handler)
```

- **Keys:**
  - `cache`, `rateLimit` and `headers`;
  - `cors`, `bodyLimit` and `timeout`;
  - `revalidate` and `prerender`, which are the existing exports.

  `export const cache` and the `headers` config keep working as shorthands for the same thing.
- **Precedence:** config path rules (in order), then layouts (outside in), then the route, then the method. The
  most specific wins per key, and `null` turns a key off at any level. What a handler sets on its response still
  wins over all of them, as `headers` documents today.
- **Cache:**
  - typed options (`public`, `private`, `noStore`, `maxAge`, `sMaxAge`, `staleWhileRevalidate`, `staleIfError`,
    `immutable`, `vary`) produce `Cache-Control`, plus `CDN-Cache-Control` (RFC 9213) when `cdn` differs. Raw
    strings are still accepted.
  - **Server-side response cache:** `cache.server: { ttl, key: (ctx) => …, store }` keeps whole responses for
    pages and endpoints, not only ISR pages. The store is memory (bounded, RFC 0017), `ctx.kv`, Workers KV, the
    Cache API, Redis/Valkey, or the app's own. Personal responses (`private`, cookies set, `Authorization`) are
    never stored unless the key says how to separate users.
  - **Tags:** `tags` label cached responses. `invalidateTag('blog')` clears them in the server cache, and in the
    CDN through the host's purge API where there is one (Cloudflare cache tags, Vercel, Netlify, Fastly
    surrogate keys).
- **Built so far (the render options):** a page or `GET` endpoint takes three exports, each a plain value or an
  object. `prerender` is `true` or `{ entries }`. `revalidate` is seconds or `{ after, every, stale, tags }`: the
  server response cache, for pages and endpoints, with `every` on a timer where the host keeps one (`fyrqo/serve`,
  `fyrqo-server`; a build warning elsewhere), tags and `revalidateTag()` (this RFC's `invalidateTag`), and the
  build's copy of a `prerender` + `revalidate` route as the cache's first entry. `cache` is a string, `false` or the
  typed directives above (without `staleIfError`, `vary` and `cdn` yet), and wins over the header `revalidate`
  derives. `app.revalidate.stale` is the default `stale`; `app.cache: { store, maxEntries, maxHosts }` replaces
  `app.isr`. Both runtimes.
- **Built (the `rules` model):** `rules` in the config by path (`**` added to the one path syntax: any number of
  segments), `export const rules` in a `+layout` (covering the pages and the endpoints below it), `+page` and
  `+server`, and `rules` in a method's `route({ … })`, with the precedence and `null` above. The keys reuse the
  existing option types: `cache`, `rateLimit` (`{ limit, window, key }`, `window` in seconds, `key` `ip`, `session`
  or `global`), `headers`, `cors` (in place of `backend.cors`, preflights included), `bodyLimit` (bytes, a 413),
  `timeout` (milliseconds or `'30s'`, the 504 error page), `revalidate` and `prerender`. The module exports
  `cache`, `rateLimit`, `revalidate` and `prerender` and the `headers` config are shorthands. A rate limit counts per
  place it was written (`/api/**`, `admin/+layout`, the route). The build resolves a route's levels once and gives
  them to the Rust runtime with the route; the path rules go under them per request on both runtimes.
  `revalidateTag()` purges a CDN by tag only when the app asks: `app.cdn: { host }` for Cloudflare, Vercel or
  Netlify (credentials from environment variables; both runtimes), or `cdn` in `src/hooks.ts` with the app's own
  purge for any CDN (TS runtime; a Rust build warns). Never inferred from the adapter (the framework turns on nothing
  the app didn't ask for); a failure is logged, and tagged answers carry the tag header. `fyrqo routes` prints each route's effective rules per page and method with where each
  value came from; the OpenAPI document has `x-rate-limit`, the 429 and `Cache-Control` per operation. On static
  hosts, path rules' `cache` and `headers` go into `_headers`; a rate limit is a build error and `cors`, `bodyLimit`
  and `timeout` are warnings naming the rule (decided against an error: options combine as written, security
  aside). Not built: duration strings for `window` and sizes for `bodyLimit`, `key: 'user'`, a header or a
  function, `skip`, other rate-limit stores, `CDN-Cache-Control`, `staleIfError`, `vary`, `cache.server` with a
  key function, and Fastly. With §5's security and versions: a rate limit's 429, then a missing credential's 401
  (`api.securityCheck: 'enforce'`), then `bodyLimit`'s 413, all before guards and hooks; the 401 first because both
  read headers only, and a caller that may not call the operation learns nothing of its limits nor has its body read
  (as Fastify, whose auth runs in `onRequest`, before the body's limit is checked). An endpoint picked by its version
  header has its version route's rules over the path rules of the URL requested and of its own path; its `timeout`
  504 is the operation's answer (`Deprecation`, `Sunset`, `Vary`); a preflight, which has no version header, gets the
  default version's CORS.
- **Rate limits:** the RFC 0018 design, under this model.
  - `key`: `'ip'`, `'user'`, `'session'`, a header, or a function.
  - `store`: memory, `ctx.kv`, Durable Objects, Cloudflare's rate-limiting binding, Redis/Valkey, or the app's
    own.
  - `skip(ctx)`.
  - It answers `429` with the `RateLimit` and `Retry-After` headers.
- **Visible:** `fyrqo routes` prints the effective rules of every route (where each value came from), and the
  OpenAPI document shows rate limits and cache headers per operation.
- **Static hosts:** path rules that can be static (headers, cache) also go into `_headers` and the host's config,
  as `headers` does today. Rules that need a server (rate limits, the server cache) are a build error on the
  static adapter, naming the rule.

### 8. Both runtimes

Everything above that runs at request time, hooks and rules included, is in the spec and works on both runtimes, with parity tests: base
prefix, versions, deprecation headers, uploads, ranges, pagination, webhook verification and response validation.
Build-time parts are written once in TypeScript: services, type generation, the diff and the contract package.

## Cost

- No client cost unless the app imports `fyrqo/client` (tree-shaken per feature).
- Server: per-request work only for features a route uses.
- `fyrqo sync` gains a fetch, for `clients` given as URLs only.

## Alternatives

- **tRPC-style function calls instead of HTTP contracts:** they're typed in one repository only, and can't be
  called from other languages or documented as a public API. Fyrqo's HTTP contract plus generated types gives the
  same editor experience, and works everywhere.
- **GraphQL:** a different model. Apps that want it can mount a GraphQL server in an endpoint.
- **gRPC:** out of scope for the framework. A service can use it beside Fyrqo.

## Adoption

Additive. One app with one deployable stays as it is. `services`, `clients`, `api.base` and the rest are opt-in.
The i18n fix only changes apps whose API isn't under `/api`, and it changes them to the right behaviour.

## Implementation plan

1. The i18n fix (unlocalized paths from the build), and `api.base`.
2. The type helpers (`Params`, `Query`, `Body`, `ResponseOf`, `ErrorOf`, `RequestOf`, and `LoaderData` and
   `ActionData` by route id), then `contract`,
   `implement` and `api.call`.
3. Before and after hooks (global, layout, route, method), typed `locals`, `background` and `ctx.defer`.
4. Route rules: the model and precedence, typed `cache`, the server response cache with stores, tags and
   `invalidateTag`, rate limits, `fyrqo routes`. Done: typed `cache`, the response cache for pages and endpoints
   with stores, tags and `revalidateTag` (the render options in §7), rate limits (RFC 0018), and the `rules` model
   with its precedence, CDN purges by tag, `fyrqo routes` with the effective rules, and the static adapter's checks.
5. Typed errors, response validation in development, and client `timeout`, `retry` and hooks.
6. `clients` from OpenAPI documents, and `fyrqo api diff`. Done: `clients` (a URL, a file or a package; any OpenAPI
   3.0 to 3.2 document) typed through `Clients` and `ClientSchemas`, a URL's document fetched only by `fyrqo sync` and
   kept in `clients/<name>.json` for offline builds, and `fyrqo api diff` with `--fail-on breaking` and `--json`. The
   base URL is the client's `baseUrl` option (the document's `servers` URL is shown in the generated file, which holds
   no code). `--contract` is step 12.
7. `services`: config, build, dev, the isolation check and generated service types.
8. Uploads, ranges, pagination and typed streams.
9. Security schemes, versions and deprecation headers. Done: `api.security`, `api.defaultSecurity` and
   `route({ security })` in the document, enforced with `api.securityCheck: 'enforce'`, `credentials()`,
   `api.version`, `deprecated` and `sunset`, on both runtimes.
10. Webhooks. Done: `sign`, `verifyWebhook` and `api.webhooks`, on both runtimes.
11. `testClient`.
12. The contract package (`--contract`), `api.implements` and `fyrqo api verify`, with a tested example of a
    contracts package used by three repositories.

Each step covers both runtimes where it applies, with docs and examples in a new "APIs and services" section. That
section includes one example repository per topology, each tested in CI.

## Decided

- **Service ports in `fyrqo dev`:** one port with a prefix per service by default. `dev.servicePorts: true` gives
  each its own port.
- **Generated service and client types** are files in `.fyrqo/types/` that extend the `Services` and `Clients`
  interfaces of `fyrqo/client`, the pattern `Routes` and `ApiPaths` use today. There is no virtual module:
  `import type { Services } from 'fyrqo/client'`.
- **The type helpers** (`Params`, `Query`, `Body`, `ResponseOf`, `ErrorOf`, `RequestOf`) are exported by `fyrqo/client`
  and take a route id, an OpenAPI path, a contract or a `route()` handler. `Query` and `Body` are the validated
  shapes, as the typed client takes them today (a field with a default is present).
- **`contract`, `implement`** are exported by `fyrqo/openapi`; `call` is a method of the typed client. A contract whose
  method or path differs from its route's is a build error, on every build that has an `implement` in a route.
- **Hooks (§6):** `before` and `after` in `src/hooks.ts`, layouts, pages and endpoints, and in a `route()` spec for one
  method, on both runtimes. Order: rate limits, global, then each layout from the outermost in and the route, each with
  its guard before its own hooks, validation, the method's, the handler, then the `after` hooks last first, on every
  answer (error pages too). (Up to 0.22 all guards ran first, so none saw what a hook had found out.) A `before` goes on,
  adds `{ locals }`, answers with a response, or throws. `background(hook)` and `ctx.defer(task)` run after the
  response, at most `BACKGROUND_MAX_TASKS` at once per process (past it a response waits for its own), failures to
  `handleError` with `where: 'background'`. A contract holds schemas only: hooks belong to the route that implements
  it. In the Rust build a hook is a function declared in the file and named in the list.
- **Hooks, typed `locals` and channels (§6):** what a `before` returns in `{ locals }` is typed through the generated
  `.fyrqo/types/routes.d.ts`: `src/hooks.ts`'s on every context, a layout's on the routes below it
  (`RequestContext<'/x'>`), a page's or endpoint's on its route, a method's on its handler; `sequence` keeps them. A
  list that mixes a sync hook returning nothing with hooks that add locals is written `as const` (TypeScript reduces a
  plain array's element type). `ctx.route.id` is the matched route's id on both runtimes (`null` where none matched,
  the channel's path on a channel connection). Opening a channel connection runs the global `before`, then the
  channel module's own; one can refuse it or add locals. `#[fyrqo::before]`/`#[fyrqo::after]` mark hooks in a Rust
  crate: called directly on the Rust runtime, through the addon or Wasm with the context as JSON on the TS runtime.
- **Typed errors (§5):** `ApiError` stays what a failed call throws. `isApiError<E, M>(e)` types it for an endpoint
  named as `ErrorOf` takes one, and `throw: false` resolves to `{ ok: true, status, data, response } | { ok: false,
  status, problem, response }` (`ApiResult<E, M>`). Statuses are the finite union `ErrorStatus` (300 to 599), so the
  declared ones narrow to their own body and every other one to the plain problem (`ProblemBody | null`). Network
  failures and timeouts still reject with `throw: false`.
- **Response validation (§5):** `api.validateResponses` (per stage; on in `dev`, which tests' `loadApp` uses, off in
  `preview` and production). Only then does the server entry import `checkResponse` and `operations.json` carry the
  response schemas, so a production build has none of it. A JSON body (`application/json`, `+json`) that breaks the
  schema of its status (or `default`) becomes a `500` problem, `detail` naming the status and the operation
  (`GET /api/users/[id]`) and `errors` the fields, logged as well; the same bytes on both runtimes. Undeclared
  statuses, other media types and `HEAD` pass.
- **Typed forms (§2):** `implement(contract, handler)` is also a page's `action`. The contract is a `POST` to the
  page (any other method or path fails the build). The post is validated before the handler runs, on both runtimes;
  invalid input renders the page again with a `400`, and `form` is `{ values, errors, issues }`: the fields as sent
  (text), the first message of each invalid field, and every issue as a `400` problem lists them. `PageProps` types
  `form.values` and `form.errors` by the body's fields (a wrong name is a type error). The handler may return data
  for the page or a `Response`; each side's fields read as `undefined` on the other, so neither needs narrowing. A
  `json()` answer is an endpoint's and a type error there. `FormInvalid`, `FormValues`, `FieldErrors` and `FormSubmitted` are exported
  types of `fyrqo/openapi`.
- **Client (§5):** `timeout` bounds each try (`AbortSignal.timeout`, combined with the call's `signal` through
  `AbortSignal.any`). `retry` is a policy, `(failure) => ms | undefined`; `backoff()` is the built-in one, a module
  of its own so apps that don't retry carry none of it (idempotent methods or an `Idempotency-Key`, network
  failures, timeouts and 408/425/429/500/502/503/504, full jitter, `Retry-After` up to a bound, limits in
  `defaults.ts`). Hooks are `onRequest` (each try), `onResponse` (may replace the answer) and `onError` (once per
  failed call), each a function or a list.
- **Webhooks (§5):** Standard Webhooks, as its spec and reference libraries write them. `sign(payload, secret, { id,
  timestamp })` in `fyrqo/server` returns the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers
  (`v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`, the key the bytes of a `whsec_` base64 secret).
  `verifyWebhook(request, secret | secrets, { tolerance, store })` returns `{ id, timestamp, body, payload }` and,
  like `error()`, throws an `HttpError`: `400` for missing or malformed headers or a body that isn't JSON, `401` for a
  timestamp outside the tolerance (`WEBHOOK_TOLERANCE`, 300 s either way) or no matching signature (compared in
  constant time, any of the header's space-separated `v1` entries against any secret, for rotation), `409` for a
  replay. A replay is a delivery's id and timestamp seen before, not its id alone: the spec's senders keep the id
  and sign each retry anew, so refusing a seen id would refuse the retry of a message whose handler failed. Seen
  deliveries live in `store` (`ctx.kv` or any `KvStore`; `false` for none) until their timestamp leaves the window,
  or by default in the process's memory, at most `WEBHOOK_REPLAY_MAX_ENTRIES` (RFC 0017). `api.webhooks` lists the
  events in the document's `webhooks` (one `post` each, the payload schema and the three headers) and types them as
  `ApiWebhooks`. The Rust runtime has `fyrqo::webhooks`, and compiles both calls in portable code; both test the
  vectors of `crates/fyrqo/tests/fixtures/webhooks.json`, the first the reference libraries' own.
- **Security, versions and deprecation (§5):** `api.security` holds OpenAPI Security Scheme objects by name
  (`components.securitySchemes`; `api.openapi.security` is merged, `api.security` wins), `api.defaultSecurity` the
  document's `security`, and `route({ security })` an operation's: any one of its schemes is enough, `[]` is public.
  `api.securityCheck` is the app's choice: `'document'`, the default (`API_SECURITY_CHECK`), keeps the schemes in
  the document and the client only, as Fastify, Elysia, Hono and NestJS do, so upgrading changes nothing.
  `'enforce'` opts in: both runtimes then check presence only, after rate limits and before guards, hooks and
  validation. Without the credential where a scheme says (`Authorization` with the `http` scheme, any case; `oauth2`
  and `openIdConnect` a bearer token; an `apiKey`'s header, query parameter or cookie; `mutualTLS` always passes,
  being the TLS layer's), the answer is a `401` RFC 9457 problem with one `WWW-Authenticate` challenge per scheme
  (`Bearer`, `Basic realm="<its name>"`, and for API keys, which have no registered scheme,
  `ApiKey name="…", in="…"`) and the audit event `security.missing`. Verifying it is the app's, in a guard or a
  `before` hook. A name `api.security` lacks is a build error under `'enforce'` (a warning otherwise), and fails
  closed at run time; `fyrqo sync` types `security` by the declared names (`ApiSecuritySchemes`). The typed client
  has no per-operation metadata at run time, so `credentials(hook)` (`fyrqo/client`, its own budget) is driven by
  the challenges: an operation's first `401` asks `hook` for a challenged scheme, and its later calls carry the
  credential from the start. The refused call goes again once only when the `401` is the presence check's problem
  (type `tag:fyrqo.com,2026:missing-credential`, RFC 4151, on both runtimes), which comes before anything of the app
  ran; a guard's or handler's `401` is never replayed. `api.version: { header, path, default }` maps `/users` with
  `Api-Version: 2` to the served endpoint at `<api.base>/v2/users` (`path`, `API_VERSION_PATH`), else routes the
  path as it is; a path version wins, values are `[A-Za-z0-9][\w.-]*`, endpoint answers get `Vary: <header>`, and
  a version picked by the header skips the response cache. `deprecated: Date | string` sends `Deprecation:
  @<seconds>` (RFC 9745, which has no form without a date, so `true` only marks the document) and `sunset` sends
  `Sunset: <IMF-fixdate>` (RFC 8594), on every answer of the operation whose handler set none; the values are
  computed once by the build and passed to the Rust runtime in `operations.json`. A sunset before the deprecation is
  a warning. The typed client says a deprecation once per operation outside production, and `api.d.ts` marks the
  operation `@deprecated`. Both runtimes test the vectors of `crates/fyrqo/tests/fixtures/api.json`.
