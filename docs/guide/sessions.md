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

```tsx title="src/routes/login/+page.tsx"
import type { PageProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'
import { signIn } from '../../lib/auth.ts' // your check of the name and the password

export async function action(ctx: RequestContext) {
  const user = await signIn(await ctx.request.formData())
  if (!user) return { error: 'Wrong name or password' }
  await ctx.session.regenerate() // a new session id after sign-in: no session fixation
  ctx.session.set('userId', user.id)
  ctx.session.set('role', user.role)
  return redirect('/account')
}

export default ({ form }: PageProps<'/login'>) => (
  <form method="post">
    <label>Name <input name="user" autocomplete="username" required /></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required /></label>
    <button>Sign in</button>
    {form?.error && <p role="alert">{form.error}</p>}
  </form>
)
```

```tsx title="src/routes/account/+page.tsx"
import type { PageProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'

export function loader(ctx: RequestContext) {
  const userId = ctx.session.get('userId')
  if (!userId) throw redirect('/login')
  return { userId }
}

export default ({ data }: PageProps<'/account'>) => <h1>Account of {data.userId}</h1>
```

| Method | What it does |
| --- | --- |
| `get(key)`, `has(key)` | Read a value |
| `set(key, value)`, `delete(key)` | Change it (values are JSON) |
| `regenerate()` | A new id with the same data, and the sign-in time set. Call it after sign-in. With `{ owner }` it says [whose session it is](#signing-out-on-every-device) |
| `destroy()` | Clear it and expire the cookie ([sign-out](#signing-out)). With `{ everywhere: true }` on every device |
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

**Caches.** A page or `GET` endpoint that reads the session of a signed-in visitor is answered with
`Cache-Control: private` unless your app says otherwise, so no cache on the way shows it to someone else
([details](/docs/rendering#the-header-cache)).

**Keys and rotation.**
- `SESSION_SECRET` (change the name with `secretEnv`) holds one or more keys, comma-separated, each at least 32
  characters. A platform binding of that name works too, for example a Workers secret.
- The first key encrypts and any listed key decrypts. To rotate, put the new key first and keep the old one until
  sessions sealed with it have expired.
- In production, a request fails with a message naming the variable when no key is set.
- In `fyrqo dev`, a missing key is replaced by one for the dev server's lifetime, with a warning.

**The cookie** is named `__Host-fyrqo-session`. The `__Host-` prefix makes browsers require `Secure`, `Path=/` and
no `Domain`, so a subdomain can't set or read it. `fyrqo dev` drops the prefix. Change the name with `cookie`.
An answer that sets it says `Cache-Control: private, no-store`, whatever the app or the config's `headers` say, so no
cache in front of the app keeps one visitor's cookie for another.

**Type the values** through declaration merging:

```ts title="src/session.d.ts"
export {} // makes the file a module, so this adds to Fyrqo's types and does not replace them

declare module 'fyrqo/router' {
  interface SessionData {
    userId: string
    role: 'admin' | 'member'
    cart: string[]
  }
}
```

### Signing out

`destroy()` ends the session. Answer with a redirect, as after signing in:

```tsx title="src/routes/logout/+page.tsx"
import { type RequestContext, redirect } from 'fyrqo/server'

export async function action(ctx: RequestContext) {
  ctx.session.destroy()
  return redirect('/')
}

export default () => (
  <form method="post">
    <button>Sign out</button>
  </form>
)
```

With [client navigation](/docs/navigation#client-mode), what the browser kept for the session goes with it, after
`destroy()` and after `regenerate()`. The router removes the results that `resource` saved under a `cacheKey` in session
and local storage. Then the browser loads the next page as a document, so the stores, the data and the pages in memory end
too. Back loads the page again that was open. What is left is for your app to decide:

- **What a store saved** (`persist`) stays, since a theme or a guest's cart is not the account's. For one that is, call
  `$reset()` as the person signs out, or name the person in its `key`.
- **Results in IndexedDB or a storage of your own** stay, and so do all of them without client navigation or with
  `data-reload` on the form. Name the person in the `key` or the `cacheKey`, such as `` cacheKey: `orders-${userId}` ``,
  and nobody is shown the result of another.
- **Another tab** keeps what it has in memory until it loads a document. Tell the open tabs with a `BroadcastChannel`, and
  let them call `location.reload()`.
- **A call of your own** that ends the session (`fetch('/api/logout', { method: 'POST' })`) is not the router's. Load the
  next page as a document after it: `location.assign('/')`.

An [installed app](/docs/pwa#pages-of-a-signed-in-visitor) keeps no page of a signed-in visitor for offline, unless you
turn that on. Then they go with the sign-out, if it is a form or a call and not a link.

### Signing out on every device

Say at the sign-in whose session it is. Then you can end all sessions of that person, on every device:

```ts title="src/lib/devices.ts"
import { endSessions, type RequestContext } from 'fyrqo/server'

/** At the sign-in, in place of `regenerate()`. */
export const signedIn = (ctx: RequestContext, userId: string) =>
  ctx.session.regenerate({ owner: userId })

/** "Sign out on all devices". */
export const signOutEverywhere = (ctx: RequestContext) => ctx.session.destroy({ everywhere: true })

/** After a new password: this session stays, the others end. */
export const passwordChanged = (ctx: RequestContext) => ctx.session.regenerate({ others: 'end' })

/** From an admin's page, a webhook or a job: a closed account, a stolen phone. */
export const lockOut = (ctx: Pick<RequestContext, 'kv'>, userId: string) => endSessions(ctx, userId)
```

- **The owner** is a text of up to 256 bytes (256 plain letters) that never changes, such as the user's id. A later `regenerate()` keeps
  it and `destroy()` drops it.
- **What it needs** is a [stored `ctx.kv`](/docs/storage) that all servers of the app share: `sqlite` with a file on one
  machine, `cloudflare-kv` on Workers, or a driver of your own. It keeps one mark for each person whose sessions were
  ended, under `fyrqo:session-owner:<owner>`, for as long as a session can live (`maxAge`) and an hour more, as the
  clocks of your servers can differ. A longer `maxAge` counts for sessions from before too, so end them again after you
  raise it.
- **With `data.kv` in memory**, a restart would bring ended sessions back. So `owner` and `endSessions()` fail there
  outside development, and the message says what to set. Sessions kept in that same memory (`store: 'kv'`) end with it, so
  there they work, for one process.
- **It costs** one read of `ctx.kv` for a request whose session has an owner, and one more when the session is written. A
  session without an owner costs none.
- **When `ctx.kv` fails**, a request whose session has an owner fails with a 500. An ended session is never taken for a
  live one.
- **A request that is still running** when the sessions end finishes its work, and its session does not come back.
  `regenerate()` with options fails in it: the visitor signs in again.
  Without a request, nothing tells the device: it is signed out from its next request on. A [channel](/docs/realtime) that
  is open stays open until your app closes it.
- **On Workers KV** another place can take up to a minute to see the change. Until then a session goes on there, and a
  sign-in there may have to be done again.
- **Data of stored sessions** that end this way leaves the store when its time is over. No request gets it before that.
- **Sessions from before** you named an owner have none: `endSessions()` does not reach them. To end all sessions of the
  app, change `SESSION_SECRET`.

### Keeping sessions on the server

By default the data is in the cookie: nothing to set up, but browsers take 4,096 bytes of one, which is about 2,900
letters of session data once they are encrypted. A request that puts more in fails with a `500`, and the log names the
largest values. `fyrqo dev` warns before that. And a session lives until it times out. With cookie storage, changing an ID or clearing the browser cookie cannot
revoke a copy held elsewhere. A request that is still running when the visitor signs out can bring the session back, if
it changes or prolongs it and its answer comes last. Choose server storage for immediate revocation, or [end all
sessions of the person](#signing-out-on-every-device).
`store: 'kv'` keeps the data in [`ctx.kv`](/docs/storage) instead, under `fyrqo:session:<id>`, and the
cookie carries only the encrypted id:

```ts
export default defineConfig({
  plugins: [sessions({ store: 'kv' })],
  data: { kv: { driver: 'sqlite', path: 'state.db' } },
})
```

- **Ending a session on the server** is deleting its key: `ctx.kv.delete('fyrqo:session:' + id)`. The next request
  with that cookie starts a new session.
- `regenerate()` and `destroy()` delete the old key themselves.
- The key lives as long as the session can: it is written again with the cookie, at most the idle timeout ahead.

Use a shared driver (`sqlite` with a shared file path on one server, `cloudflare-kv` on Workers) when more than one process serves the app, as a built TypeScript server does [on every core](/docs/deployment#capacity).
Both runtimes read and write the same keys.

**Requests that change one stored session at the same time** (two tabs, a page and its islands) are all kept: each
applies its own changes, the keys it set or deleted, to the newest stored data. For one key, the later request wins.

- `regenerate()` and `destroy()` happen whatever another request has written meanwhile. Each ends the id that its
  request came with: when both happen in the same moment, the answer that the browser gets last decides.
- A change that comes after another request ended the session (a sign-out, or a `regenerate()` that gave it a new id)
  is not kept, so a session that ended does not come back. The log says so.
- Of two sign-ins at the same moment (a double click), each gets a session: a request that calls `regenerate()` and sets
  values has one of its own, with these values.
- When the visitor was signed in before (the session had a `regenerate()`), only the first of two such requests gives a
  new session. The other one's answer has no cookie, because the session it came with may have ended by a sign-out.
- Requests wait for each other within one server, five seconds at most. Servers that share a store do not: of two
  changes within the same few milliseconds, the last one wins, also over a sign-out.
- Workers KV takes one write per second to a key, so there the second change is written a second later. When KV
  refuses to prolong a session that nobody changed, the request goes on and a later one prolongs it.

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

// Without an `error` listener, a lost connection ends the server. With one, the client connects again by itself.
const redis = await createClient({ url: String(process.env.REDIS_URL) })
  .on('error', (e) => console.error('[redis]', e))
  .connect()
const session = { ...options.session, store: redisSessions(redis) }
export const handler = createApp(manifest, { ...options, session }, seed)
```

Serve this `handler` as [your own host](/docs/deployment#your-own-host) does.

**What Fyrqo guarantees around a store.**
- **The id** is 128 random bits Fyrqo draws. It travels in the encrypted cookie, so a client can't pick one (no
  session fixation), and an id read from the store or a log can't be turned into a cookie without your keys.
- **The cookie** carries the id and the session's timestamps, never its data.
- **The timeouts** are the cookie's: a session past `idle` or `maxAge` is over, whatever the store still holds.
- **A store that fails fails the request** with a 500: your [error page](/docs/error-handling), and `handleError`
  hears of it. Fyrqo never goes on with a session it could not read, never sends a cookie for data the store did not
  keep, and never answers a sign-out that left the session alive in the store.

`kvSessionStore(kv, prefix)` is the store over any `KvStore` (what `store: 'kv'` uses), and `memorySessionStore()`
keeps sessions in the process, for tests. A store object is a TS-runtime store. In Rust, implement
`fyrqo::session::SessionStore` and pass it to `App::builder().session_store(Arc::new(…))`; `KvSessionStore` is the
store over `ctx.kv`.

## Guards

A route protects itself with `guard`, next to its loader or handlers:

```tsx title="src/routes/admin/+layout.tsx"
import type { LayoutProps } from 'fyrqo'
import { type RequestContext, redirect } from 'fyrqo/server'

/** Covers every page and endpoint under /admin. */
export function guard(ctx: RequestContext) {
  if (!ctx.session.has('userId')) throw redirect('/login', 303)
  return ctx.session.get('role') === 'admin'
}

export default ({ children }: LayoutProps<'/admin'>) => children
```

`role` is what the [sign-in](#sessions) stored. An open session keeps it, even after you change the user's role. To take
a role away at once, read the user from your data on each request, as in [Middleware](/docs/middleware).

**When guards run.**
- After routing and before any loader, action or endpoint handler.
- Layout guards run first, outermost first, then the page's or endpoint's own.
- The first guard that refuses answers the request.
- The `before` hooks of `src/hooks.ts` and of the layouts outside it have run. Their `locals` are there, such as the
  signed-in `user`. The hooks of its own file run after it ([the whole order](/docs/middleware#before-and-after-hooks)).

**What a guard returns.**
- `false`: a 403, rendered by the nearest `+error` page whose layouts [let the visitor in](/docs/error-handling#what-a-refused-visitor-sees).
- `redirect()`, `error()` or any `Response`, thrown or returned: that answer. Another error is a 500.
- Anything else: the request goes on.

`guard` is server-only: the compiler strips it from the browser bundle, like `loader`.

**With `revalidate`.** A guarded route can be cached. The guard still runs for every request, and those it lets in share
one copy, rendered without any of them: `ctx.session` can't be read there. The answers say
`Cache-Control: private, no-cache`, so no CDN gives the copy to someone the guard would refuse. More on
[Rendering](/docs/rendering#behind-a-guard-or-a-hook).

**Step-up.** For a sensitive action, ask for a recent sign-in:

```ts
export const guard = (ctx: RequestContext) => {
  const age = ctx.session.authAge()
  if (age === undefined || age > 300) throw redirect('/login?step-up=1', 303)
}
```

**Typed `ctx.locals`.** What a `before` hook returns [is typed](/docs/middleware#typed-locals). Write a layout's guard as
a `Guard` (`import type { Guard } from 'fyrqo'`): its `ctx.locals` has the fields of `src/hooks.ts`, and not those
of hooks that run later. What a guard or `handle` puts there by hand needs a declaration, once for every loader:

```ts title="src/app.d.ts"
export {} // as above

declare module 'fyrqo/router' {
  interface Locals {
    user?: { id: string; name: string; role: 'admin' | 'member' }
  }
}
```

## Provider recipes

The [integration app](https://github.com/fyrqo/fyrqo/tree/main/recipes) tests these server-side examples
with local keys and synthetic identities. Choose a provider and install just its dependencies. The provider
SDKs here run in TypeScript. A native app can perform the same checks at a trusted gateway.

For browser sign-in, use `sessions({ store: 'kv' })` with a shared, durable store and a secret from server
configuration. Keep CSRF checks on, rate-limit sign-in and verification, and give private responses
`Cache-Control: no-store`. Apply the [proof table migration](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/session.ts)
to a shared database before serving traffic. Its conditional insert protects concurrent callbacks, including
requests with the same old session. Periodically remove expired `oidc` and `passkey` records after the
challenge window and clock skew. Keep the latest `totp` counter per account. After successful sign-in,
discard the previous session data and rotate the ID. On failure return a generic refusal without logging
tokens, callback query strings, secrets or provider errors.

### OpenID Connect

Use [the code flow](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/oidc.ts) with `openid-client`.
Discover a configured HTTPS issuer using your registered client credentials. Keep the callback fixed and
register its exact URL. Send the visitor to the URL returned by `start(ctx)`. The callback calls
`finish(ctx)`, checks the result and redirects to a fixed local path on success. The example binds state,
nonce and S256 PKCE to a five-minute server-side transaction. It verifies the ID token and uses issuer plus
subject for the account key. See [OAuth security best practices](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1).

### Passkeys

[The passkey example](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/passkey.ts) authenticates an
enrolled discoverable credential with `@simplewebauthn/server`. Configure the origin and relying party on the
server. During [registration](https://simplewebauthn.dev/docs/packages/server) require recent authentication,
verify the registration response and save the credential ID, public key, counter and opaque user handle.
Send `start(ctx)` to the browser's authenticator. Check the response shape before calling `finish`.
It consumes a single-use challenge and verifies the origin, relying party, user handle, user verification
and signature. Implement `advance` as an atomic check of the stored credential, owner, revocation state
and previous counter. Persist the new counter before sign-in.

### A second factor for sensitive actions

[The TOTP example](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/step.ts) loads an enrolled
`otpauth` factor using the signed-in account. Keep the secret encrypted on the server. Submit codes via a
protected POST. `stepUp` accepts the current interval once and rotates the session. Export `recentFactor`
as the route's `guard` to require that account and a fresh second factor within five minutes.
Check the caller's permissions for the resource separately. See [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html#section-5.2)
and [reauthentication guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html).

### API keys and bearer tokens

[Fyrqo's credential check](/docs/openapi) checks presence. In a guard or `before` hook, verify the credential
using [these examples](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/api.ts). Return 401 if it
fails, then check permission and use 403 for authenticated callers without access.

- For an API key, issue 32 random bytes once, base64url encoded. Accept it in a header over HTTPS. Use its
  digest to look up a live, scoped grant, including expiry and revocation checks. Apply per-client quotas.
  See the [OWASP REST guide](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html).
- For JWT access tokens, configure `jose` with the issuer's trusted public key, expected algorithm, token
  type, audience, lifetime and scope. Supply keys from a trusted rotation policy. Keep the access-token
  policy separate from ID token validation as described in [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html#section-3.12).

### SAML and mutual TLS through a gateway

[The origin guard](https://github.com/fyrqo/fyrqo/blob/main/recipes/src/auth/gateway.ts) requires mutual TLS
between the gateway and the origin. Restrict origin ingress to the gateway. Require a verified client
certificate and pin the gateway fingerprint in `ctx.tls.peer`, allowing both pins during rotation. A host
without a verified peer fails closed. The gateway must strip both incoming identity headers, then set only
the one opaque account ID for the authenticated method. Reject conflicting headers.

- For SAML, configure the gateway to validate signatures, issuer, destination, audience, expiry and request
  binding and to reject replay. Map the trusted issuer and subject to the account. Follow the
  [SAML security checklist](https://cheatsheetseries.owasp.org/cheatsheets/SAML_Security_Cheat_Sheet.html).
- For mutual TLS from the caller, the gateway verifies the client chain, lifetime, intended usage and
  revocation, then maps the certificate to an account. The certificate on the origin connection identifies
  the gateway itself. See [RFC 9440's proxy requirements](https://www.rfc-editor.org/rfc/rfc9440.html#section-2).

## Rate limits

The built-in memory and SQLite drivers increment counters atomically. A custom `KvStore` can
implement `increment(key, { ttl })`, returning the new count and setting the expiry in seconds
when creating a counter. With only `get` and `set`, and when the store fails, each server goes by what it
counted itself and by what the store shows of the others: a request is never refused because a count could not
be stored, and the log says so once. Use an atomic shared driver to enforce a common limit across workers
([on Cloudflare](/docs/cloudflare#exact-counts)).

Limit requests by path with the [`rateLimit()` plugin](/docs/plugins#built-in-plugins) (`app.rateLimit` before), or
in the route itself:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { rateLimit } from 'fyrqo/plugins'

export default defineConfig({
  plugins: [rateLimit({ '/api/*': { limit: 100, window: 60 } })],
})
```

```ts
// src/routes/login/+page.tsx: 5 requests a minute per address (opening the page is one)
export const rateLimit = { limit: 5, window: 60 }
```

**How it counts.**
- A fixed window: `limit` requests per `window` seconds.
- The count is per `key`:
  - `ip`, the default: the client's address (`CF-Connecting-IP` on Cloudflare). Behind a proxy, set the number of
    proxies in [`server.trustProxy`](/docs/deployment#forwarded-request-headers): with `true` a visitor can pick the
    address that is counted. IPv6 addresses count by their network, the first 64 bits, because a home or a server
    usually has all addresses of one. `ipv6Prefix` in the rule sets another length, `128` for each address on its own.
  - `session`: `ctx.session.id`, or the address until the visitor has a session.
  - `global`: everyone together.
- Every matching rule counts: the config's, those of the layouts and the route's.
- Addresses that do not exist count too, once a guard or hook of [their folder](/docs/error-handling#what-a-refused-visitor-sees)
  would be asked. Past the limit it is not, and the answer is the 404 page anybody gets there, not a `429`.
- Counts live in `ctx.kv`. In memory (the default), that's per process, and a built TypeScript server runs one process
  per core. Point `data.kv` at a shared store to count [across workers](/docs/deployment#capacity) and instances.

**What it answers.**
- Past the limit: a `429`, before any guard, loader or handler runs, with `Retry-After`.
- Every limited answer carries the IETF `RateLimit-Policy` and `RateLimit` fields (`"/login";r=4;t=42`), so clients
  can slow down before they're refused.
- Both runtimes count and answer the same.

## Idempotency keys

For a write that clients may retry, mark the endpoint or the page whose action it is.

```ts
// src/routes/api/orders/+server.ts
import { json, type RequestContext } from 'fyrqo/server'

export const idempotent = { ttl: 86_400 } // seconds a first answer is kept; one day by default

export const POST = async (ctx: RequestContext) => {
  const { lastInsertRowid } = await ctx.db.run('INSERT INTO orders (total) VALUES (?)', [29])
  return json({ id: String(lastInsertRowid) })
}
```

The build includes support automatically for routes marked this way. For a shared default, list
`idempotency({ ttl: 3600 })` from `fyrqo/plugins` in your config and export `const idempotent = {}`
on each participating route. A route's own `ttl` wins. The plugin alone leaves all writes unchanged.

A client sends an `Idempotency-Key` header (a fresh random value per operation). Then:

- **A repeat** with the same key and the same request gets the first answer again, without running the handler.
  Replayed responses carry `Idempotency-Replayed: true` and omit `Set-Cookie`.
  A redirect keeps its status and location, also a thrown one.
- **While the first still runs,** a repeat gets a `409` with `Retry-After: 1`. The first runs to its end when its visitor has left, so a
  repeat after that gets its answer. If the server or the host ends the first on its way, nobody knows how much it
  did: repeats get the `409` for five minutes, and then the next one runs.
- **The answer reaches the client** also when `ctx.kv` fails to store it (the log says so). A key that cannot be
  noted before the handler runs is a `500`, and the handler has not run.
- **The same key with a changed fingerprint** gets a `422`. The fingerprint covers the visitor scope, method,
  host, path, query, body bytes, `Content-Type`, `Accept`, `Authorization`, configured version and API key
  headers or cookies, and the verified client certificate fingerprint. Keep the request identical on a retry. The
  boundary of a `multipart/form-data` body does not count: a client makes a new one each time it sends the same form.
- **An event stream** is delivered immediately. A repeat gets a `409` until the key expires.
- **A malformed key** gets a `400`.
- **A first answer that refuses the request or fails (4xx, 5xx)** isn't kept, so the client can try again with the
  same key, also with a corrected request. Refuse before you write: what a handler did before a `409` is done again.
- **Without the header,** or for `GET` and `HEAD`, the request runs as usual.

**With several processes, share `ctx.kv`.** The keys are kept there, in memory by default. A built TypeScript server
runs [one process per core](/docs/deployment#capacity), and a retry can reach another one, which runs the handler
again. On one machine a file is enough:

```ts title="fyrqo.config.ts"
export default defineConfig({ data: { kv: { driver: 'sqlite', path: 'state.db' } } })
```

**Keys take room.** Clients choose them, and each answer stays for its whole `ttl`: about 1 KB in memory for a small one.
The memory driver keeps the newest: at most 32 MB, and those of about 25,000 requests, in each process. Then it drops the
oldest, says so once in the log, and a repeat of one that is gone runs again. For a route that everybody can call, use a
stored driver, and add a [rate limit](#rate-limits) so that one client cannot fill it.

Keys are kept in `ctx.kv` per route and session, falling back to the visitor's address. The fingerprint is a
digest. Credentials are never added to the storage key. Use a fresh unpredictable key per operation and
authenticate in a guard before replay. Declare custom credential headers or cookies in `api.security`.
An address can be shared by several visitors. See the [IETF draft's security considerations](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header#section-5).

**Concurrency and rollout.** A handler reserves a key before reading storage and releases the reservation even
when the handler fails. A pending storage marker expires after the shorter of the route TTL and
300 seconds. The in-process reservation lasts until the operation ends. A KV read followed by a write cannot guarantee exclusivity across processes. For critical
writes use a transaction with a unique operation key at the database, including when workers share a store.
Persist the key and the operation together. A key saved before the fingerprint change can give `422` until it
expires. Check the operation's status before issuing another key. A `205` replay has [no content](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.6).

With client navigation, each posted form has a key of its own. One that got no answer is sent again
[with the same key](/docs/navigation#a-form-without-an-answer), and a second click while the first is on its way sends
nothing.

**In tests,** `createContext({ session: { userId: 'u1' } })` from [`fyrqo/test`](/docs/testing) gives a session in
memory.

## Audit events

`ctx.audit(event, details)` writes a record of something that matters later, apart from the normal logs: who did
it, what, when, from where, in which request.

```ts title="src/routes/api/orders/[id]/refund/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'

export const guard = (ctx: RequestContext) => ctx.session.get('role') === 'admin'

export async function POST(ctx: RequestContext<'/api/orders/[id]/refund'>) {
  await ctx.db.run('UPDATE orders SET refunded = 1 WHERE id = ?', [ctx.params.id])
  ctx.audit('order.refunded', { order: ctx.params.id })
  return json({ ok: true })
}
```

Each event is `{ event, at, requestId, ip, user, details }`:

- `user` is `ctx.locals.user`'s `id`, or `ctx.locals.user` itself when that is a string, a number or a BigInt (written
  as its digits). Otherwise it is `null`.
- `ip` is the client's address when the host knows it.
- `traceId` is added when [`server.telemetry`](/docs/deployment#tracing-opentelemetry) is on: the request's trace.

Events go to `audit` in `src/hooks.ts`. It runs in the background and can't change the answer:

```ts
// src/hooks.ts
import type { AuditSink } from 'fyrqo/server'

export const audit: AuditSink = async (event) => {
  const body = JSON.stringify(event)
  const answer = await fetch('https://audit.example.com/events', { method: 'POST', body })
  if (!answer.ok) throw new Error(`the audit log answered ${answer.status}`)
}
```

The host keeps the hook's work alive after the answer (`waitUntil` on a serverless platform), and a graceful stop waits
for it. When the hook throws or rejects, the error goes to standard error, and after it the event itself, as the JSON
line below.

Without an `audit` hook, each event is one JSON line on standard output (`{"audit":{…}}`), for the host's log
collector. A BigInt in `details` is written as its digits, in quotes.

Fyrqo writes its own events too:

| Event | When | `details` |
| --- | --- | --- |
| `session.regenerated` | `ctx.session.regenerate()` | |
| `session.destroyed` | `ctx.session.destroy()` | |
| `guard.denied` | a guard refused: `false`, or an answer (`redirect()`, `error()`), thrown or returned | `route`, `status` |
| `csrf.refused` | a form posted from another site | `path` |
| `rate.limited` | a request over a rate limit | `route` |
| `security.missing` | a request without the credential an operation's [`security`](/docs/openapi#security-schemes) asks for (a 401) | `route` |

In tests, `createContext()` from `fyrqo/test` keeps what `ctx.audit` wrote in `ctx.audits`.

Both runtimes write the same events. In Rust, `audit` in `src/hooks.ts` compiles too, and `App::builder().audit(…)`
sets it by hand.
