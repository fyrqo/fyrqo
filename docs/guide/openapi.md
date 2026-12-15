---
title: OpenAPI & validation
description: Describe endpoints once with s.*, any Standard Schema or JSON Schema: validated input, RFC 9457 problems, an OpenAPI 3.2 document, a reference page and a typed client, on both runtimes.
section: Data & server
order: 10
---

# OpenAPI & validation

`route(spec, handler)` from `fyrqo/openapi` describes an endpoint. The schemas validate the request before your handler runs, document it, and type both the handler and the client.

```ts title="src/routes/api/users/[id]/+server.ts"
import { Problem, problem, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')

export const GET = route(
  {
    summary: 'Get a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid() }),
    query: s.object({ limit: s.integer().min(1).max(50).default(10) }),
    responses: { 200: User, 404: Problem },
  },
  async (ctx, { params, query }) => {
    const user = await findUser(params.id)
    return user ? json(user) : problem(404, { detail: `No user ${params.id}` })
  },
)
```

- **Schemas:** `s.string()` (`.min`, `.max`, `.email()`, `.uuid()`, `.url()`, `.pattern()`), `s.number()`, `s.integer()`, `s.boolean()`, `s.enum([...])`, `s.array()`, `s.object()` (`.strict()`), `s.union()`, `s.unknown()`, plus `.optional()`, `.nullable()`, `.default()`, `.describe()`, `.named()`. They emit **JSON Schema 2020-12** and implement **Standard Schema**.
- **Validation:** bad params, query or body get `400 application/problem+json` (**RFC 9457**) listing each failing field. Query strings are coerced (`"10"` → `10`). The TS and Rust runtimes give identical messages.
- **Responses:** `responses` maps each status (or `default`) to its body's schema. It documents the endpoint, types the client's errors by status ([Typed errors](#typed-errors)), and checks your handler's answers in development ([Response validation](#response-validation)).

### Response validation

In `fyrqo dev` and in tests (`loadApp`), each endpoint's answer is checked against the schema its `responses` declare for the status, or `default` for a status they don't list. A JSON body that doesn't match is replaced by a `500` problem that names the operation and each wrong field, and the same lines are logged in the terminal:

```json
{
  "type": "about:blank",
  "title": "Internal Server Error",
  "status": 500,
  "detail": "The 200 response of GET /api/users/[id] does not match its schema.",
  "errors": [{ "path": "/name", "message": "Expected string" }]
}
```

- **What is checked:** `application/json` and `+json` bodies (`problem()`'s `application/problem+json` included) whose status has a schema. Other answers, statuses the route doesn't declare, and `HEAD` requests go out as they are.
- **Production:** off in `preview` and production builds, which then carry none of the check (the server entry doesn't import it) and spend nothing on it. `api: { validateResponses: true }` turns it on everywhere, or per stage (`{ dev: true, production: false }` is the default).
- **Both runtimes:** the Rust runtime checks the same answers against the JSON Schemas the build writes into `operations.json`, and answers with the same bytes. A library schema without JSON Schema is checked by its library on the TS runtime only.

### Contract first

A contract holds an endpoint's method, path and schemas, and nothing else, so islands, tests and other services can import it. The route implements it:

```ts title="src/contracts/users.ts"
import { contract, Problem, s } from 'fyrqo/openapi'

export const User = s.object({ id: s.string().uuid(), name: s.string() }).named('User')

export const getUser = contract({
  method: 'GET',
  path: '/api/users/[id]', // a route id, or the OpenAPI path '/api/users/{id}'
  params: s.object({ id: s.string().uuid() }),
  query: s.object({ limit: s.integer().min(1).max(50).default(10) }),
  responses: { 200: User, 404: Problem },
})
```

```ts title="src/routes/api/users/[id]/+server.ts"
import { implement, problem } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { getUser } from '../../../../contracts/users.ts'

export const GET = implement(getUser, async (ctx, { params, query }) => {
  const user = await findUser(params.id)
  return user ? json(user) : problem(404, { detail: `No user ${params.id}` })
})
```

`implement` validates and types the input as `route()` does, and the contract's schemas document the endpoint. A `json()` that is not the contract's 2xx body is a type error; other responses (`problem()`, a plain `Response`) are allowed. A contract whose method or path is not the route's fails the build, naming both. Both runtimes serve it: the Rust compiler reads `implement` like `route()`.

A page's `action` can implement a contract too, a `POST` to the page: its form gets typed values and field errors, and works without JavaScript. See [Typed forms](/docs/data-loading#typed-forms).

### Schemas from any library

A schema can come from what the app already uses, in `params`, `query`, `body`, `responses`, a route's `search` and a page's [typed form](/docs/data-loading#typed-forms):

| Source | Example | Validated by | In the document | Rust runtime |
| --- | --- | --- | --- | --- |
| `s.*` | `s.object({ id: s.string().uuid() })` | Fyrqo | yes | yes |
| JSON Schema (TypeBox, a generated file, an object `as const`) | `{ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as const` | Fyrqo | yes | yes |
| A Standard Schema library with JSON Schema output (Zod 4, ArkType) | `z.object({ id: z.uuid() })` | the library | yes, its JSON Schema | yes, by that JSON Schema |
| A Standard Schema library without it (Valibot, a custom refinement) | `v.object({ id: v.string() })` | the library | `{}`, unless `api.toJsonSchema` converts it | only with `api.toJsonSchema` |
| A type only | `type<User>()` | nothing: trusted input | `{}` | no |

```ts
import { z } from 'zod'
import { route, type } from 'fyrqo/openapi'

export const POST = route({ body: z.object({ title: z.string().min(1) }) }, async (ctx, { body }) => {
  body.title // string
  return json(await save(body))
})
```

- **Types:** the handler's input is typed from each: a Standard Schema's output type, a JSON Schema's own type
  when it is written `as const` (or TypeBox's), and `T` for `type<T>()`.
- **Query and form values** are strings. A library schema with JSON Schema output gets them coerced by it first
  (`?page=2` arrives as `2`), then validates them itself.
- **Fyrqo never depends on a schema library.** For one without Standard JSON Schema, give its converter:
  `api: { toJsonSchema: (schema) => toJsonSchema(schema) }` (Valibot's `@valibot/to-json-schema`, for example).
- **The Rust runtime** validates with JSON Schema. A build for it (or any `portable` build) fails on an input
  whose schema has none, and names it (`POST /api/items body`): give a converter, or set `portable: false` for a
  TS-only app.
- **Built once:** each schema's JSON Schema and validator are worked out on first use and kept, so no request,
  `parse()` or channel message rebuilds them.

### Portable patterns

`.email()`, `.uuid()`, `.url()` and the date formats are one rule each, shared by both runtimes: a value one accepts, the other accepts, whitespace included (JavaScript's `\s`, on both). Compiled patterns are kept, so a schema's `pattern` is compiled once, not per request.

`.pattern()` is matched by JavaScript's engine on the TS runtime and by Rust's `regex-lite` on the native one. The syntax both compile with the same meaning:

- literals and escaped punctuation (`\.`, `\/`, `\-`), `.`, `^`, `$`, `\b`, `\B`
- classes: `[a-z]`, `[^/]`, `\d`, `\w`, `\s` and their negations
- groups: `(…)`, `(?:…)`, `(?<name>…)`; alternation `|`
- quantifiers: `*`, `+`, `?`, `{n}`, `{n,}`, `{n,m}`, and their lazy forms (`*?`)
- code points: `\x41`, `\u0041`, `\u{1F600}`

Lookahead and lookbehind (`(?=`, `(?!`, `(?<=`, `(?<!`), backreferences (`\1`, `\k<name>`), Unicode property escapes (`\p{L}`), `\c`, `\0`, `[\b]`, the empty classes `[]` and `[^]`, an unescaped `[` inside a class, and `&&`, `--` or `~~` in a class are outside it: `regex-lite` can't compile them. Every `pattern` in a `route()`, `search` or channel schema is checked when you build, and one outside the subset stops the build with its operation and schema path. A TS-only app (`portable: false`) keeps them: its validator is JavaScript's. `\d`, `\w` and `\b` are ASCII on both runtimes; `\s` also matches non-ASCII spaces (such as U+00A0) in JavaScript only, so spell out `[ \t\r\n]` when that matters. Likewise `.` stops at `\n` on both but at `\r` only in JavaScript.

## The document and the reference page

Both are off until enabled:

```ts title="fyrqo.config.ts"
export default defineConfig({
  api: {
    openapi: { enabled: true, info: { title: 'Notes API', version: '1.0.0' } },
    docs: { enabled: { dev: true, production: false } },
  },
})
```

- `/openapi.json`: an **OpenAPI 3.2** (`3.2.1`) document, generated at build time and validated against the official schema in Fyrqo's tests.
- `/docs/api`: a searchable reference (⌘K) with schema trees, code samples and a **Try it** panel. `api.docs.staticExport` also writes it as a file.

## Typed client

`fyrqo build` writes `.fyrqo/types/api.d.ts`. Then, in an island or a separate frontend:

```ts
import { createClient } from 'fyrqo/client'
const api = createClient({ baseUrl: 'https://api.example.com' })
const user = await api.get('/api/users/{id}', { params: { id }, query: { limit: 5 } })
// typed from the route's schemas; a problem response throws ApiError
```

Inside the app, the client also takes **route ids**, typed from `.fyrqo/types/routes.d.ts` without a build: the same keys as `href()` and `PageProps`.

```ts
const user = await api.get('/api/users/[id]', { params: { id } })
```

A `route()` handler is typed from its schemas; a plain `GET = () => json(data)` endpoint from what it passes to `json()`. Arguments are required when the route has params or a body. Where both name the same URL, the OpenAPI path (`{id}`) and the route id (`[id]`) give the same types.

A contract is called with `call`, which takes its method and path from it. `import type` is enough, so the contract adds no bytes to the island:

```ts
import type { getUser } from '../contracts/users.ts'
const user = await api.call(getUser, { params: { id } })
```

**Types for every part of a call**, from `fyrqo/client`. Each takes a route id, an OpenAPI path, a contract (`typeof getUser`) or a `route()` handler (`typeof GET`):

```ts
import type { Body, ErrorOf, Params, Query, RequestOf, ResponseOf } from 'fyrqo/client'

type P = Params<'/api/users/[id]'>              // { id: string }
type Q = Query<'/api/users/[id]', 'GET'>        // the validated query: { limit: number }
type B = Body<'/api/users', 'POST'>             // the validated body
type R = ResponseOf<'/api/users/[id]', 'GET'>   // the 2xx body
type C = ResponseOf<'/api/users', 'POST', 201>  // one status' body
type E = ErrorOf<typeof getUser>                // { status: 404; problem: … } | …
type All = RequestOf<typeof getUser>            // { params; query; body; headers }
```

Pages have the same by route id: `LoaderData<'/blog/[slug]'>` and `ActionData<'/cart'>`, as well as `LoaderData<typeof import('./+page.tsx')>`.

### Typed errors

An answer that isn't 2xx throws `ApiError`, with `status`, `problem` (the RFC 9457 body, `null` when the answer isn't JSON) and `response`. Its `problem` is typed by the statuses the endpoint declares in `responses`: `isApiError` narrows it for the endpoint you name, the way `ErrorOf` takes one.

```ts
import { isApiError } from 'fyrqo/client'

try {
  await api.call(getUser, { params: { id } })
} catch (e) {
  if (isApiError<typeof getUser>(e) && e.status === 404) e.problem // the 404 schema's type
  throw e
}
```

`throw: false` resolves to a result instead, for every status, that you narrow with `ok` and `status`:

```ts
const r = await api.get('/api/users/[id]', { params: { id }, throw: false })
if (r.ok) show(r.data)                        // the 2xx body
else if (r.status === 404) notFound(r.problem) // the 404 body the route declares
else report(r.problem)                        // any other status: a plain problem, or null
```

- **Undeclared statuses** (a `502` from a proxy, a `429` from a rate limit) get `ProblemBody | null`, the RFC 9457 fields any server may send. Statuses are a finite union (`ErrorStatus`, 300 to 599), so a check for a declared one narrows to its type alone.
- **Types:** `ApiResult<E, M>` is what `throw: false` resolves to and `ApiErrorOf<E, M>` the error a call throws, for a route id, an OpenAPI path, a contract or a `route()` handler.
- **Network failures and timeouts** still reject, also with `throw: false`: there is no answer to describe.

### Timeouts, retries and hooks

```ts
import { backoff, createClient } from 'fyrqo/client'

const api = createClient({
  timeout: 5_000,                   // each try: AbortSignal.timeout semantics
  retry: backoff(),                 // idempotent methods, exponential backoff with jitter
  onRequest: (req) => req.init.headers.set('authorization', `Bearer ${token()}`),
  onResponse: (res, req) => {},     // return a Response to replace the answer
  onError: (error, req) => log(error),
})
await api.get('/api/feed', { timeout: 1_000, signal })
await api.post('/api/orders', { body, retry: false })
```

- **`timeout`** (ms) bounds each try: it fails with a `TimeoutError` `DOMException`, as `AbortSignal.timeout()` does. It is combined with the call's own `signal` (`AbortSignal.any`), so either one stops the try. Bound a whole call, retries included, with `signal: AbortSignal.timeout(ms)`.
- **`retry`** is a policy: `(failure) => milliseconds to wait, or undefined to stop`. `backoff()` is the one Fyrqo ships, and only apps that import it carry it:
  - it retries `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` (idempotent, RFC 9110 §9.2.2), and any method sent with an `Idempotency-Key` header;
  - after a network failure, a timeout, or a `408`, `425`, `429`, `500`, `502`, `503` or `504`;
  - up to `limit` times (2), waiting a random time below a ceiling that starts at `delay` (300 ms) and doubles up to `maxDelay` (10 s), so clients that failed together don't retry together;
  - a `Retry-After` header (seconds or an HTTP-date, RFC 9110 §10.2.3) replaces the wait. One longer than `maxRetryAfter` (60 s) is not waited for: the call fails with that answer.

  `backoff({ limit, methods, statuses, delay, maxDelay, maxRetryAfter })` changes any of them. A call's `retry` replaces the client's, and `retry: false` turns it off. Aborting the call's `signal` stops a retry and the wait before it.
- **Hooks** take one function or a list:
  - `onRequest(req)` runs before each try, so a token is fresh on a retry. `req` is `{ url, init, attempt }`, and a hook may change `url` and `init` (`init.headers` is a `Headers`).
  - `onResponse(res, req)` runs on each answer before it is read, and may return another `Response` (after refreshing a token, say).
  - `onError(error, req)` runs once when a call fails, after its retries: an `ApiError` (also with `throw: false`), a `TimeoutError` or a network error.

The typed client's size is budgeted: `createClient` is {{size:client}} brotli, {{size:client-retry}} with `backoff()` ([budgets](/docs/budgets)).

A `+server.ts` or `+page.tsx` can also export `search` (an `s.object`): the query string is then parsed into `ctx.search` for every method, and the schema appears in the document. See [Search params](/docs/routing#search-params).

## Other services' APIs

Any OpenAPI 3.0, 3.1 or 3.2 document types the same client, whatever the service is written in. Name each one in `clients`:

```ts title="fyrqo.config.ts"
export default defineConfig({
  clients: {
    billing: { openapi: 'https://billing.internal/openapi.json' }, // a URL
    shop: { openapi: './contracts/shop.yaml' },                    // a file, JSON or YAML
    users: { openapi: '@acme/users-contract' },                    // a package: its openapi.json
  },
})
```

`fyrqo sync` reads each document and writes `.fyrqo/types/clients/<name>.d.ts`. The client is then typed: paths, params, query, bodies, responses, and the problem of each error status the document declares.

```ts
import { createClient, type Clients, type ClientSchemas } from 'fyrqo/client'

const billing = createClient<Clients['billing']>({ baseUrl: env.BILLING_URL })
const invoice = await billing.get('/invoices/{id}', { params: { id } })
type Invoice = ClientSchemas['billing']['Invoice'] // a named schema of its document
```

- **Builds stay offline.** Only `fyrqo sync` fetches a URL. It keeps a copy in `clients/<name>.json` (`cache` moves it); commit it. `fyrqo build` and `fyrqo dev` type the client from that copy and never fetch, so a build is reproducible. When the service can't be reached, `fyrqo sync` says so and keeps the last copy.
- **The base URL** is the client's `baseUrl` option, usually from the environment, since each deployment calls its own. The document's first `servers` URL, with its variables set to their defaults, is shown in the generated file.
- **What is read:** `$ref`s inside the document (schemas, parameters, request bodies, responses, and pointers into a schema), `oneOf`/`anyOf` (a union), `allOf` (an intersection), `nullable` (3.0) and `type: [..., 'null']` (3.1), `enum` and `const`, `additionalProperties`, tuples (`prefixItems`), and schemas that contain themselves. A schema with no TypeScript form (`not`, `if`, a `pattern`) is left wider, never wrong.
- **What a caller sends:** a field with a `default` is optional. Bodies are sent as JSON, so an operation's JSON media type is the one typed. A `$ref` to another file is `unknown`: bundle the document first.
- **Not typed:** header and cookie parameters (pass them as `headers`), range statuses (`4XX`) and `default` (they get the plain problem), and the methods the client has no call for (`HEAD`, `OPTIONS`, `TRACE`, `QUERY`).

### Breaking changes

`fyrqo api diff <old> <new>` compares two documents (files, URLs or packages) and says, for each change, whether a client written against the old one can break on it:

```
breaking      GET /invoices/{id} response 200 (application/json).total: removed
breaking      POST /invoices request body (application/json).currency: added, required
non-breaking  GET /invoices query status: added
2 breaking, 1 non-breaking
```

What a client sends may grow and what it receives may shrink, never the other way:

| Change | In a request (sent) | In a response (received) |
| --- | --- | --- |
| A field removed | not breaking (the server ignores it), unless the object now takes no other fields | breaking |
| A field added | breaking when required | not breaking |
| A field made required | breaking | not breaking |
| A field made optional | not breaking | breaking |
| A type narrowed (`string \| null` → `string`), an enum value removed, a stricter `maxLength`, `minimum`, `pattern` or `format` | breaking | not breaking |
| A type widened, an enum value added, a looser bound, a `oneOf`/`anyOf` branch added | not breaking | breaking |

An operation, a status (`200` → `201` is a status removed), a response body, a response header or a media type taken away is breaking; one added is not. A path whose parameters were only renamed (`{id}` → `{invoiceId}`) is the same operation.

- `--fail-on breaking` exits with 1 when a change is breaking: a CI gate.
- `--json` prints `{ breaking, nonBreaking, changes: [{ breaking, at, change }] }`.
- It exits with 2 when a document can't be read.

In CI, compare the document of `main` with the pull request's (here `api.openapi.output: 'openapi.json'` writes it at build time and it is committed):

```yaml title=".github/workflows/api.yml"
name: API
on: pull_request
jobs:
  breaking-changes:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: bun run build
      - run: git fetch --depth=1 origin main
      - run: git show origin/main:openapi.json > /tmp/openapi-main.json
      - run: bunx fyrqo api diff /tmp/openapi-main.json openapi.json --fail-on breaking
```

## Webhooks

Fyrqo signs and verifies webhooks as the [Standard Webhooks](https://www.standardwebhooks.com) specification writes them, so they work with any sender or receiver that follows it. Each delivery carries three headers: `webhook-id`, `webhook-timestamp` (Unix seconds) and `webhook-signature`, which is `v1,` followed by the base64 HMAC-SHA256 of `id.timestamp.body`. A secret is `whsec_` followed by base64 key bytes (24 to 64 bytes is the spec's range). Both functions come from `fyrqo/server`, use Web Crypto, and work on both runtimes.

### Sending

```ts title="src/jobs/notify.ts"
import { sign } from 'fyrqo/server'

const body = JSON.stringify({ type: 'order.paid', timestamp: new Date().toISOString(), data: order })
await fetch(endpoint.url, {
  method: 'POST',
  body,
  headers: { 'content-type': 'application/json', ...(await sign(body, endpoint.secret)) },
})
```

`sign(payload, secret, { id, timestamp })` returns the three headers for `payload`, which must be the exact body you send (a string or bytes). `id` defaults to `msg_` and 128 random bits, and `timestamp` to now. When you retry a delivery, keep its `id` and sign it again: the receiver uses the id to tell a retry from a new message.

List the events you send in `api.webhooks`, and the OpenAPI document gets a `webhooks` section with each payload's schema and the three headers:

```ts title="fyrqo.config.ts"
import { s } from 'fyrqo/openapi'

const Order = s.object({ id: s.string(), total: s.number() }).named('Order')

export default defineConfig({
  api: {
    openapi: { enabled: true },
    webhooks: {
      'order.paid': {
        summary: 'An order was paid',
        payload: s.object({ type: s.literal('order.paid'), timestamp: s.string(), data: Order }),
      },
    },
  },
})
```

Each event is a `post` with a JSON body. A payload can be `s.*`, JSON Schema, or another library's schema, as an endpoint's can. `operationId` defaults to the event name in camel case (`orderPaid`). The generated `.fyrqo/types/api.d.ts` also types each payload by event name, as `ApiWebhooks` in `fyrqo/client`.

### Receiving

```ts title="src/routes/api/hooks/+server.ts"
import { json, verifyWebhook } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const event = await verifyWebhook<{ type: string; data: unknown }>(
    ctx.request,
    ctx.platform.env.WEBHOOK_SECRET,
    { store: ctx.kv },
  )
  if (await alreadyProcessed(event.id)) return json({ ok: true })
  await handle(event.payload)
  return json({ ok: true })
}
```

`verifyWebhook(request, secret, options)` returns `{ id, timestamp, body, payload }`, where `payload` is the body parsed as JSON. It reads a copy of the request, so the handler can still read the body. A delivery that fails a check throws an `HttpError`, as `error()` does, so the sender gets the status without any code of yours. The checks run in this order:

| Check | Status |
| --- | --- |
| a missing or empty `webhook-id`, `webhook-timestamp` or `webhook-signature`, or a timestamp that isn't a whole number of seconds | `400` |
| a timestamp more than `tolerance` seconds from now, either way (default 300, as in the Standard Webhooks libraries) | `401` |
| no `v1` signature in the header matches any of the secrets | `401` |
| a body that isn't JSON | `400` |
| the same delivery received before | `409` |

- **Signatures** are compared in constant time. The header may hold several signatures separated by spaces, and any one may match. Entries of other schemes (`v1a`, `v2a`) or malformed entries are skipped.
- **Rotating a secret:** pass a list, `verifyWebhook(request, [newSecret, oldSecret])`, while senders switch over. A delivery signed with any of them passes.
- **Replays:** a delivery is its id and timestamp. Both are signed, so a copied request can't change either, and a copy that arrives while its timestamp is still within the window gets a `409`. A sender's retry of the same message is signed again with a new timestamp, so it passes. Deduplicate by `event.id` in your own data, inside the transaction that handles the event, if you must process a message only once.
- **Where deliveries are remembered:**
  - by default, in the process's memory, at most 10,000 at a time (the oldest are dropped first);
  - `store: ctx.kv`, or any `KvStore`, when several instances serve the endpoint, each delivery kept only until its timestamp leaves the window;
  - `store: false` turns the replay check off.

  A store has no atomic insert-if-absent, so two copies that arrive at the same instant may both pass. A secret that isn't `whsec_` and base64, or an empty list, is a mistake in the app and fails the request with a `500`.

In portable code (the Rust runtime), `verifyWebhook` takes `ctx.request` and an object literal whose `store` is `ctx.kv` or `false`, and `sign` signs a text body. A store of your own is TS-only. The two runtimes are tested against the same vectors, starting with the Standard Webhooks reference libraries' own.
