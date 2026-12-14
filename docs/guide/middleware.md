---
title: Middleware
description: handle in src/hooks.ts runs for every request; before and after hooks run around routes, layouts and methods, and background work runs after the response.
section: Data & server
order: 9
---

# Middleware

Export `handle` from `src/hooks.ts` and it runs **for every request**: pages, endpoints, form posts and error pages. It gets the request before routing and decides what to do with it:

```ts title="src/hooks.ts"
import type { Handle } from 'fyrqo/server'
import { redirect } from 'fyrqo/server'
import { findUser } from './lib/users.ts'

export const handle: Handle = async ({ ctx, resolve }) => {
  // 1. Share data with every loader, action and endpoint (type it with `Locals`).
  const id = ctx.session.get('userId')
  ctx.locals.user = id ? await findUser(id) : undefined

  // 2. Refuse whole sections (or put a `guard` in the section's layout).
  if (ctx.url.pathname.startsWith('/admin') && !ctx.locals.user) throw redirect('/login')

  // 3. Render the page (or run the endpoint)...
  const response = await resolve(ctx)

  // 4. ...and change the response.
  response.headers.set('x-frame-options', 'DENY')
  return response
}
```

Loaders read it back from `locals`:

```ts title="src/routes/account/+page.tsx"
export const loader = ({ locals }: RequestContext) => ({ name: (locals.user as User).name })
```

## What `handle` can do

| To | Do this |
| --- | --- |
| Continue | `return resolve(ctx)` |
| Answer itself | `return new Response('Too many requests', { status: 429 })` |
| Redirect | `throw redirect('/login')` |
| Show an error page | `throw error(403, 'Admins only')`: renders the nearest `+error` page |
| Change the response | `const res = await resolve(ctx)`, then `res.headers.set(…)` |

`ctx` has `request`, `url`, `locals`, `platform` (Cloudflare bindings and the like, typed by `fyrqo sync`) and `setHeader`. Route `params` don't exist yet: routing happens inside `resolve`.

## Before and after hooks

`handle` runs before routing, for everything. A hook runs after routing, so it knows the route: export `before` and
`after` lists from `src/hooks.ts` (every route), a `+layout` (every route below it), a `+page` or `+server` (that
route), or a method's `route()` (that method):

```ts title="src/hooks.ts"
import { background, type RequestContext } from 'fyrqo/server'

async function session(ctx: RequestContext) {
  return { locals: { user: await findUser(ctx.cookies.get('user')) } }
}

async function securityHeaders({ response }: { ctx: RequestContext; response: Response }) {
  response.headers.set('x-frame-options', 'DENY')
}

async function audit({ ctx, response }: { ctx: RequestContext; response: Response }) {
  await sendToAuditLog(ctx.requestId, response.status)
}

export const before = [session]
export const after = [securityHeaders, background(audit)]
```

```ts title="src/routes/orders/+server.ts"
export const POST = route(
  { body: Order, before: [checkStock], after: [background(sendConfirmation)] },
  async (ctx, { body }) => json(await createOrder(ctx.locals.user, body), { status: 201 }),
)
```

They run in this order:

1. the guards (`guard` in layouts and the route), and rate limits;
2. the global `before`, then the layouts' from the outermost in, then the route's;
3. for a `route()` method: validation, then the method's `before` (it gets the validated input too);
4. the handler;
5. the `after` hooks in the opposite order: the method's, the route's, the layouts' from the innermost out, the
   global ones. They run on every answer, error pages included.

| A `before` can | Do this |
| --- | --- |
| Go on | return nothing |
| Add to `locals` | `return { locals: { user } }` |
| Answer itself | `return json({ error: 'busy' }, { status: 429 })`: the hooks after it and the handler don't run; every `after` still does |
| Stop | `throw error(403)` or `throw redirect('/login')` |

An `after` gets `{ ctx, response }`: change the response's headers, or return another response to send instead.

### Work after the response

- **`background(hook)`** in a list runs that hook after the response has been sent, never delaying it. A `before` in
  the background can't add `locals` or answer; an `after` in the background sees the status and headers.
- **`ctx.defer(task)`** does the same from a handler or hook: `ctx.defer(() => sendEmail(user))`.

The host keeps such work alive (`waitUntil` on Workers, Vercel and Netlify; Fyrqo's server finishes it before a
graceful stop). A failure goes to `handleError` with `where: 'background'`. At most `BACKGROUND_MAX_TASKS` (1024) run at
once per process: past that, a response waits for its own deferred work, so nothing is dropped and memory stays bounded.

### In the Rust build

Hooks compile to Rust like handlers when each one is a function declared in the same file and named in the list
(`[auth, background(audit)]`). A `before` answers with `json()`, `problem()` or `new Response()`, or stops with
`throw error(…)`/`throw redirect(…)`. A hook imported from another file, or a list built at runtime, fails the build
with the line to change; put shared hooks in a layout, or wrap the import in a local function.

## Before the first request: `init`

`init` in the same file runs **once**, before the first request is answered: open a connection, warm a cache, check
that a service answers. Both runtimes run it.

```ts title="src/hooks.ts"
import type { Init } from 'fyrqo/server'

export const init: Init = async ({ env }) => {
  await fetch(`${env.SEARCH_URL}/health`).then((r) => {
    if (!r.ok) throw new Error('search is down')
  })
}
```

- `env` holds the host's bindings (`server.env` with Fyrqo's server, the Worker's `env` on Cloudflare).
- A request that arrives while `init` runs waits for it. On hosts that start per request (Workers, functions),
  the first request runs it.
- With `server.health` on, the readiness check (`/_fyrqo/ready`) answers 503 until `init` has finished, so an
  orchestrator sends no traffic before then. See [Health, readiness and metrics](/docs/deployment#health-readiness-and-metrics).
- When `init` throws, the error is logged, readiness stays 503 and requests get a 503: an instance that could not
  start never serves half started.

## Notes

- **Prerendered pages and static files skip `handle`**: hosts serve them as files. `handle` runs once for each prerendered page at build time (with no cookies), never per visitor. Protect pages with a login by keeping them server-rendered.
- Keep it fast: it runs before every response. Load data in loaders, which run in parallel.
- There's one `hooks.ts` per app. To compose several steps, list them in `before` and `after`, or combine them with `sequence(a, b)`.
