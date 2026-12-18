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
import { defineConfig } from 'fyrqo/config'
import { sessions } from 'fyrqo/plugins'

export default defineConfig({ plugins: [sessions({ maxAge: 86_400, idle: 1_800 })] })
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
  plugins: [sessions({ store: 'kv' })],
  data: { kv: { driver: 'sqlite' } },
})
```

- **Ending a session on the server** is deleting its key: `ctx.kv.delete('fyrqo:session:' + id)`. The next request
  with that cookie starts a new session.
- `regenerate()` and `destroy()` delete the old key themselves.
- The key lives as long as the session can: it is written again with the cookie, at most the idle timeout ahead.

Use a shared driver (`sqlite` on one server, `cloudflare-kv` on Workers) when more than one process serves the app.
Both runtimes read and write the same keys.

### Your own session store

Anywhere else (Redis, Postgres, your own service) is a `SessionStore`: three methods over the session's id.
Fyrqo ships the interface and the store over `ctx.kv`, not drivers for other products:

```ts title="src/lib/sessions.ts"
import type { SessionStore } from 'fyrqo/server'

/** The calls this store makes: node-redis's client has them, and any other client can be wrapped to. */
interface Redis {
  get(key: string): Promise<string | null>
  set(key: string, value: string, options: { EX: number }): Promise<unknown>
  del(key: string): Promise<unknown>
}

export function redisSessions(redis: Redis, prefix = 'session:'): SessionStore {
  return {
    async get(id) {
      const text = await redis.get(prefix + id)
      return text === null ? null : JSON.parse(text)
    },
    async set(id, data, { ttl }) {
      await redis.set(prefix + id, JSON.stringify(data), { EX: ttl })
    },
    async delete(id) {
      await redis.del(prefix + id)
    },
  }
}
```

| Method | Called |
| --- | --- |
| `get(id)` | On a request whose cookie names a session: its data, or `null` when there is none (never stored, ended, or expired) |
| `set(id, data, { ttl })` | When the session changed, or is kept alive: keep the data `ttl` seconds (at least 1, at most the idle timeout) |
| `delete(id)` | After `regenerate()` (the old id) and `destroy()`: the session ends on the server |

Give it to the handler where it is made. The options of `fyrqo.config.ts` reach the built server as JSON, where an
object loses its methods, so a store written there is refused when the config is read:

```ts title="server.ts"
import { createClient } from 'redis'
import { createApp } from './dist/server/app.js'
import { manifest, options } from './dist/server/entry.js'
import { seed } from './dist/server/seed.js'
import { redisSessions } from './src/lib/sessions.ts'

const redis = await createClient({ url: process.env.REDIS_URL }).connect()
const session = { ...options.session, store: redisSessions(redis) }
export const handler = createApp(manifest, { ...options, session }, seed)
```

**What Fyrqo guarantees around a store.**
- **The id** is 128 random bits Fyrqo draws. It travels in the encrypted cookie, so a client can't pick one (no
  session fixation), and an id read from the store or a log can't be turned into a cookie without your keys.
- **The cookie** carries the id and the session's timestamps, never its data.
- **The timeouts** are the cookie's: a session past `idle` or `maxAge` is over, whatever the store still holds.
- **A store that fails fails the request** with a 500. Fyrqo never goes on with a session it could not read, never
  sends a cookie for data the store did not keep, and never answers a sign-out that left the session alive in the
  store.

`kvSessionStore(kv, prefix)` is the store over any `KvStore` (what `store: 'kv'` uses), and `memorySessionStore()`
keeps sessions in the process, for tests. A store object is a TS-runtime store. In Rust, implement
`fyrqo::session::SessionStore` and pass it to `App::builder().session_store(Arc::new(…))`; `KvSessionStore` is the
store over `ctx.kv`.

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

Limit requests by path with the [`rateLimit()` plugin](/docs/plugins#built-in-plugins) (`app.rateLimit` before), or
in the route itself:

```ts
// fyrqo.config.ts
import { rateLimit } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [rateLimit({ '/api/*': { limit: 100, window: 60 } })],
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

For a write that clients may retry, mark the endpoint or the page whose action it is.

```ts
// src/routes/api/orders/+server.ts
export const idempotent = { ttl: 86_400 } // seconds a first answer is kept; one day by default
```

The build includes support automatically for routes marked this way. For a shared default, list
`idempotency({ ttl: 3600 })` from `fyrqo/plugins` in your config and export `const idempotent = {}`
on each participating route. A route's own `ttl` wins. The plugin alone leaves all writes unchanged.

A client sends an `Idempotency-Key` header (a fresh random value per operation). Then:

- **A repeat** with the same key and the same request gets the first answer again, without running the handler.
  Set-Cookie headers are not replayed.
- **While the first still runs,** a repeat gets a `409`.
- **The same key with a changed fingerprint** gets a `422`. The fingerprint covers the visitor scope, method,
  host, path, query, body bytes, `Content-Type`, `Accept`, `Authorization`, configured version and API key
  headers or cookies, and the verified client certificate fingerprint. Keep the request identical on a retry.
- **An event stream** is delivered immediately. A repeat gets a `409` until the key expires.
- **A malformed key** gets a `400`.
- **A first answer that is a server error (5xx)** isn't kept, so the client can retry with the same key.
- **Without the header,** or for `GET` and `HEAD`, the request runs as usual.

Keys are kept in `ctx.kv` per route and session, falling back to the visitor's address. The fingerprint is a
digest. Credentials are never added to the storage key. Use a fresh unpredictable key per operation and
authenticate in a guard before replay. Declare custom credential headers or cookies in `api.security`.
An address can be shared by several visitors. See the [IETF draft's security considerations](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header#section-5).

**Concurrency and rollout.** A handler reserves a key before reading storage and releases the reservation even
when the handler fails. A KV read followed by a write cannot guarantee exclusivity across processes. For critical
writes use a transaction with a unique operation key at the database, including when workers share a store.
Persist the key and the operation together. A key saved before the fingerprint change can give `422` until it
expires. Check the operation's status before issuing another key. A `205` replay has [no content](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.6).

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
| `security.missing` | a request without the credential an operation's [`security`](/docs/openapi#security-schemes) asks for (a 401) | `route` |

In tests, `createContext()` from `fyrqo/test` keeps what `ctx.audit` wrote in `ctx.audits`.

Both runtimes write the same events. In Rust, `audit` in `src/hooks.ts` compiles too, and `App::builder().audit(…)`
sets it by hand.
