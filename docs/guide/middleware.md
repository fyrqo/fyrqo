---
title: Middleware
description: One handle function in src/hooks.ts runs for every request, for auth, locals, redirects and response headers.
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
- There's one `hooks.ts` per app. To compose several steps, call them in order inside `handle`.
