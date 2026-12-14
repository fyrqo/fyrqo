---
title: Cookies, sessions & request safety
description: Cookies with secure defaults, sessions in an encrypted cookie, guards, rate limits and idempotency keys, the same on both runtimes.
section: Data & server
order: 14
---

# Cookies, sessions & request safety

## Cookies

Every loader, action, endpoint and hook gets `ctx.cookies`:

```ts
export function loader(ctx: RequestContext) {
  const theme = ctx.cookies.get('theme') ?? 'light'
  ctx.cookies.set('visited', '1', { maxAge: 31_536_000 })
  return { theme }
}
```

- `get(name)` and `getAll()` read the request's cookies, decoded.
- `set(name, value, options)` adds a `Set-Cookie` to the response. A later `get` in the same request sees the new
  value.
- `delete(name, { path, domain })` expires a cookie in the browser.

**Defaults:** `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/`. Browsers accept `Secure` cookies on
`http://localhost`, so development needs no change.

**Options:** `maxAge`, `expires`, `path`, `domain`, `secure`, `httpOnly`, `sameSite`, `partitioned` and
`priority`.

**Refused:** a cookie browsers would drop throws instead of failing silently: `SameSite=None` without `Secure`,
a `__Host-` cookie with a `Domain` or another `Path`, and an invalid name.

## Sessions

Turn sessions on in `fyrqo.config.ts`, and set the keys in the environment:

```ts
export default defineConfig({ app: { session: { maxAge: 86_400, idle: 1_800 } } })
```

```sh
SESSION_SECRET="$(openssl rand -base64 48)"
```

Then `ctx.session` is there everywhere `ctx` is:

```ts
// src/routes/login/+page.tsx
export async function action(ctx: RequestContext) {
  const user = await signIn(await ctx.request.formData())
  await ctx.session.regenerate() // a new session id after sign-in: no session fixation
  ctx.session.set('userId', user.id)
  return redirect('/account')
}

// src/routes/account/+page.tsx
export function loader(ctx: RequestContext) {
  const userId = ctx.session.get('userId')
  if (!userId) return redirect('/login')
  return { userId }
}
```

| Method | What it does |
| --- | --- |
| `get(key)`, `has(key)` | Read a value |
| `set(key, value)`, `delete(key)` | Change it (values are JSON) |
| `regenerate()` | A new id with the same data, and the sign-in time set. Call it after sign-in |
| `destroy()` | Clear it and expire the cookie (sign-out) |
| `authAge()` | Seconds since the last `regenerate()`, for step-up checks before a sensitive action |
| `id`, `isNew` | A random id (for logs and audit) and whether the request brought no valid session |

**How it's stored.** The session lives in one cookie, encrypted and signed with AES-256-GCM:

- **Format:** `v1.` followed by the IV and the ciphertext. The key is derived from your secret with HKDF-SHA256,
  and the cookie's name is bound into the encryption, so a value can't be moved to another cookie.
- **Storage:** nothing is kept on the server.
- **Both runtimes:** the TypeScript and Rust runtimes read and write the same format, so a request can land on
  either.

**Timeouts.**
- **Absolute:** `maxAge` (default one day) from when the session started.
- **Idle:** `idle` (default 30 minutes) without a request.
- An expired session reads as new. A session in use is written again once a quarter of the idle time has passed,
  so it doesn't time out while someone is active.

**Keys and rotation.**
- `SESSION_SECRET` (change the name with `secretEnv`) holds one or more keys, comma-separated, each at least 32
  characters. A platform binding of that name works too, for example a Workers secret.
- The first key encrypts and any listed key decrypts. To rotate, put the new key first and keep the old one until
  sessions sealed with it have expired.
- In production, a request fails with a message naming the variable when no key is set.
- In `fyrqo dev`, a missing key is replaced by one for the dev server's lifetime, with a warning.

**The cookie** is named `__Host-fyrqo-session`. The `__Host-` prefix makes browsers require `Secure`, `Path=/` and
no `Domain`, so a subdomain can't set or read it. `fyrqo dev` drops the prefix. Change the name with `cookie`.

**Type the values** through declaration merging:

```ts
// src/session.d.ts
declare module 'fyrqo/router' {
  interface SessionData {
    userId: string
    cart: string[]
  }
}
```

### Keeping sessions on the server

By default the data is in the cookie: nothing to set up, but a cookie holds about 4 KB, and a session lives until it
times out. `store: 'kv'` keeps the data in [`ctx.kv`](/docs/storage) instead, under `fyrqo:session:<id>`, and the
cookie carries only the encrypted id:

```ts
export default defineConfig({
  app: { session: { store: 'kv' } },
  data: { kv: { driver: 'sqlite' } },
})
```

- **Ending a session on the server** is deleting its key: `ctx.kv.delete('fyrqo:session:' + id)`. The next request
  with that cookie starts a new session.
- `regenerate()` and `destroy()` delete the old key themselves.
- The key lives as long as the session can: it is written again with the cookie, at most the idle timeout ahead.

Use a shared driver (`sqlite` on one server, `cloudflare-kv` on Workers) when more than one process serves the app.
Both runtimes read and write the same keys.

## Guards

A route protects itself with `guard`, next to its loader or handlers:

```ts
// src/routes/admin/+layout.tsx: covers every page and endpoint under /admin
export function guard(ctx: RequestContext) {
  if (!ctx.session.has('userId')) throw redirect('/login', 303)
  return ctx.session.get('role') === 'admin'
}
```

**When guards run.**
- After routing and before any loader, action or endpoint handler.
- Layout guards run first, outermost first, then the page's or endpoint's own.
- The first guard that refuses answers the request.

**What a guard returns.**
- `false`: a 403, rendered by the nearest `+error` page.
- A thrown `redirect()` or `error()`: that answer.
- On the TypeScript runtime, a returned `Response` is the answer too. Throw instead to stay portable to Rust.
- Anything else: the request goes on.

`guard` is server-only: the compiler strips it from the browser bundle, like `loader`.

**Step-up.** For a sensitive action, ask for a recent sign-in:

```ts
export const guard = (ctx: RequestContext) => {
  const age = ctx.session.authAge()
  if (age === undefined || age > 300) throw redirect('/login?step-up=1', 303)
}
```

**Typed `ctx.locals`.** A guard or `handle` can put the signed-in user on `ctx.locals`. Declare it once and every
loader sees the type:

```ts
// src/app.d.ts
declare module 'fyrqo/router' {
  interface Locals {
    user?: { id: string; name: string }
  }
}
```

## Rate limits

Limit requests by path in the config, or in the route itself:

```ts
// fyrqo.config.ts
export default defineConfig({
  app: { rateLimit: { '/api/*': { limit: 100, window: 60 } } },
})

// src/routes/login/+page.tsx: 5 sign-in attempts a minute per address
export const rateLimit = { limit: 5, window: 60 }
```

**How it counts.**
- A fixed window: `limit` requests per `window` seconds.
- The count is per `key`:
  - `ip`, the default: the client's address (through `trustProxy` behind a proxy, `CF-Connecting-IP` on Cloudflare).
  - `session`: `ctx.session.id`, or the address until the visitor has a session.
  - `global`: everyone together.
- Every matching rule counts: the config's and the route's.
- Counts live in `ctx.kv`. In memory (the default), that's per instance. Point `data.kv` at a shared store to count
  across instances.

**What it answers.**
- Past the limit: a `429`, before any guard, loader or handler runs, with `Retry-After`.
- Every limited answer carries the IETF `RateLimit-Policy` and `RateLimit` fields (`"/login";r=4;t=42`), so clients
  can slow down before they're refused.
- Both runtimes count and answer the same.

## Idempotency keys

A payment or an order must not run twice when a client retries over a bad network. Mark the endpoint, or the page
whose action it is:

```ts
// src/routes/api/orders/+server.ts
export const idempotent = { ttl: 86_400 } // seconds a first answer is kept; one day by default
```

A client sends an `Idempotency-Key` header (a fresh random value per operation). Then:

- **A repeat** with the same key and the same request gets the first answer again, without running the handler.
  Set-Cookie headers are not replayed.
- **While the first still runs,** a repeat gets a `409`.
- **The same key with another body** gets a `422`.
- **A malformed key** gets a `400`.
- **A first answer that is a server error (5xx)** isn't kept, so the client can retry with the same key.
- **Without the header,** or for `GET` and `HEAD`, the request runs as usual.

Keys are kept in `ctx.kv`, per route and per visitor (their session, else their address), so one visitor can't
replay another's answer.

Forms enhanced by client navigation send a fresh key with each submission. They also ignore a second click while
the first submission is on its way.

**In tests,** `createContext({ session: { userId: 'u1' } })` from [`fyrqo/test`](/docs/testing) gives a session in
memory.

## Audit events

`ctx.audit(event, details)` writes a record of something that matters later, apart from the normal logs: who did
it, what, when, from where, in which request.

```ts
// src/routes/api/orders/[id]/refund/+server.ts
export async function POST(ctx: RequestContext) {
  await refund(ctx.params.id)
  ctx.audit('order.refunded', { order: ctx.params.id })
  return json({ ok: true })
}
```

Each event is `{ event, at, requestId, ip, user, details }`:

- `user` is `ctx.locals.user`'s `id`, or `ctx.locals.user` itself when it is a string or a number. Otherwise it is
  `null`.
- `ip` is the client's address when the host knows it.
- `traceId` is added when [`server.telemetry`](/docs/deployment#tracing-opentelemetry) is on: the request's trace.

Events go to `audit` in `src/hooks.ts`. It runs in the background and can't change the answer:

```ts
// src/hooks.ts
import type { AuditSink } from 'fyrqo/server'

export const audit: AuditSink = async (event) => {
  await fetch('https://audit.example.com/events', { method: 'POST', body: JSON.stringify(event) })
}
```

Without an `audit` hook, each event is one JSON line on standard output (`{"audit":{…}}`), for the host's log
collector.

Fyrqo writes its own events too:

| Event | When | `details` |
| --- | --- | --- |
| `session.regenerated` | `ctx.session.regenerate()` | |
| `session.destroyed` | `ctx.session.destroy()` | |
| `guard.denied` | a guard returned `false`, or a `Response` | `route`, `status` |
| `csrf.refused` | a form posted from another site | `path` |
| `rate.limited` | a request over a rate limit | `route` |

In tests, `createContext()` from `fyrqo/test` keeps what `ctx.audit` wrote in `ctx.audits`.

Both runtimes write the same events. In Rust, `audit` in `src/hooks.ts` compiles too, and `App::builder().audit(…)`
sets it by hand.
