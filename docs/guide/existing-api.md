---
title: Bring an existing API
description: Serve a finished API of Hono, Express or a Worker from a Fyrqo app through one route, and move its addresses over one at a time.
section: Data & server
order: 18
---

# Bring an existing API

An API that you already have can stay as it is. One route hands it every request under its address, and the rest of the
app is Fyrqo's.

## An API that takes a `Request`

Hono, itty-router and every Worker answer a web-standard `Request` with a `Response`. An endpoint does the same, so it
passes them on:

```ts title="src/api/app.ts"
import { Hono } from 'hono'

export const app = new Hono()
app.get('/api/health', (c) => c.json({ ok: true }))
app.post('/api/orders', async (c) => c.json(await c.req.json(), 201))
```

```ts title="src/routes/api/[...rest]/+server.ts"
import type { EndpointHandler } from 'fyrqo/server'
import { app } from '../../../api/app.ts'

const all: EndpointHandler = ({ request }) => app.fetch(request)

export { all as GET, all as POST, all as PUT, all as PATCH, all as DELETE, all as OPTIONS }
```

The API sees the address, the headers and the body as they were sent. Its answers go out as it made them, with their
status, their cookies and what they stream. A `404` for an address under `/api` is the API's own too.

On Cloudflare, hand it the bindings as well: `app.fetch(request, platform.env)`, with `platform` from the same argument.
Handlers for queues and crons move to `src/worker.ts`, each exported by name
([Cloudflare](/docs/cloudflare)).

## An API with `(req, res)`

Express, Koa and other frameworks made for Node's `http` need a server of their own. Let it run beside the app, and
pass the requests on to it:

```ts title="src/routes/api/[...rest]/+server.ts"
import type { EndpointHandler } from 'fyrqo/server'

const API = process.env.API_ORIGIN ?? 'http://127.0.0.1:4000'

const all: EndpointHandler = ({ request, url }) =>
  fetch(new Request(new URL(url.pathname + url.search, API), request), { redirect: 'manual' })

export { all as GET, all as POST, all as PUT, all as PATCH, all as DELETE, all as OPTIONS }
```

`redirect: 'manual'` sends a redirect of the API to the visitor, and does not follow it here.

## What runs before the API

- **Slashes.** With the default of [`app.trailingSlash`](/docs/routing#trailing-slashes), `/api/health/` gets a 308 to `/api/health`. For clients that keep the slash and follow no redirect, set `'ignore'`: the API then gets the address with its slash, and has to know it (`new Hono({ strict: false })`).
- **Forms of other sites.** A form post from another site is [refused with 403](/docs/security#cross-site-form-posts), and JSON is not checked. Name the sites that may post in `app.trustedOrigins`.
- **CORS.** The API answers `OPTIONS` itself, so its own CORS middleware keeps working. Use that or the [`cors()` plugin](/docs/plugins#built-in-plugins), not both.
- **Large bodies.** A body over `server.limits.bodyBytes` (10 MB) gets a 413 before the API sees it.
- **Your hooks.** [`handle`](/docs/middleware) runs around it, as around every request: a place for sign-in, logs and headers.

## Types for its callers

Fyrqo types a client from the routes it can see. An API behind `[...rest]` is one route with an answer of any kind, and an API
that `handle` in `src/hooks.ts` answers is none. For a [named app](/docs/services) of that kind, `Services['api']` is
empty. When every endpoint returns a plain `Response`, it has the addresses and not the answers. `fyrqo sync` and
`fyrqo check` say so. To give its callers types:

- **It has an OpenAPI document** (Hono, Express and others have packages that write one): name the document in [`clients`](/docs/openapi#other-services-apis), and call the API with `createClient<Clients['api']>()`.
- **It has none**: write the addresses that others call as routes, as below. Each is in `Services['api']` from then on.

## Move it over, one address at a time

A route with a fixed name wins over `[...rest]`. Write `src/routes/api/orders/+server.ts`, and `/api/orders` is answered
by it while everything else still goes to the old API. An address moves with all its methods: one that the new file does
not export gets a 405.

What you move gets [checked input](/docs/data-loading), types for its callers and a place in the
[OpenAPI document](/docs/openapi), which knows nothing of the routes inside the old API. When `[...rest]` has nothing left
to do, delete it.
