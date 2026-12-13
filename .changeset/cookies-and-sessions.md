---
'fyrqo': minor
---

`ctx.cookies` and `ctx.session` (RFC 0018). Cookies are read decoded and set with secure defaults (`Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`), and a cookie browsers would drop throws. `app.session` keeps a visitor's session in an encrypted, signed cookie (AES-256-GCM, key from `SESSION_SECRET` through HKDF, the cookie name bound in), with absolute and idle timeouts, key rotation, `regenerate()` after sign-in, `destroy()`, and `authAge()` for step-up checks. The Rust runtime reads and writes the same cookie, and TypeScript loaders that use either compile to it.

`export const guard` in a page, layout or endpoint protects it (RFC 0018): layout guards run first, outermost first, then the route's own, all before any loader, action or handler. `false` answers 403, a thrown `redirect()` or `error()` answers with it. The export never reaches the browser, and the Rust runtime runs the same guards. `ctx.locals` is typed through the new `Locals` interface.

`security.cspNonce`: a fresh nonce per rendered page in the policy's `script-src`, on every script Fyrqo writes and the scripts of `app.head`, and in `ctx.nonce` for the app's own. Page markup never gets it. Both runtimes.

Rate limits: `app.rateLimit` by path, and `export const rateLimit = { limit, window, key }` in a page or endpoint. Fixed windows counted in `ctx.kv` per client address, session or everyone; past the limit, a 429 with `Retry-After`, and the IETF `RateLimit-Policy` and `RateLimit` fields on every limited answer. Both runtimes.

Idempotency keys: `export const idempotent = { ttl }` in an endpoint or a page with an action. A repeated `Idempotency-Key` gets the first answer (kept in `ctx.kv`, per route and visitor); 409 while the first runs, 422 for the same key with another body. Forms enhanced by client navigation send a key per submission and ignore a second click while the first is on its way. Both runtimes.

`handleError` in `src/hooks.ts` hears of every unexpected server error (loaders, actions, endpoints, rendering, streamed regions, regeneration, failing error pages) with the request, the status and where it happened, to report it; it can't change the answer. `ctx.requestId` names each request (the host's id, `X-Request-Id`, the `traceparent` trace id, or a new one), and error pages get it as `requestId`. Both runtimes.

`sourcemap: 'hidden'` writes the browser build's source maps to `dist/sourcemaps/`, never served or linked, for an error reporter; `true` links them next to the files.

`ctx.audit(event, details)` writes audit events, `{ event, at, requestId, ip, user, details }`, to `audit` in `src/hooks.ts` or as JSON lines on stdout. Fyrqo records `session.regenerated`, `session.destroyed`, `guard.denied`, `csrf.refused` and `rate.limited` itself. Both runtimes.

Access logs redact the values of query parameters that carry secrets (`token`, `code`, `password`, `key`, `signature`…; `server.logs.redact` adds more) and say which server wrote them (`runtime`). The Rust server's log `time` is now ISO 8601, as the TS server's is.

`security.sri` turns on Subresource Integrity: SHA-384 `integrity` on the stylesheet, island preloads and router script, and an import map with every module's hash so `import()` is checked too. Both runtimes.

Trusted Types: Fyrqo's HTML sinks (compiled templates, pages the client router fetched, locale swaps) go through a `fyrqo` policy, so `require-trusted-types-for 'script'` with `trusted-types fyrqo` works.

`security.preset: 'strict'` gives every `security` option not set its strictest value: the CSP with Trusted Types and `base-uri 'none'`, `frameOptions: 'DENY'`, COOP and CORP `same-origin`, `permissionsPolicy`, HSTS with preload, and `sri`. `security.crossOriginResourcePolicy` is new.

`app.session.store: 'kv'` keeps session data in `ctx.kv` (`fyrqo:session:<id>`) with only the encrypted id in the cookie: sessions can hold more and be ended on the server by deleting their key. Both runtimes.

`signal(value, { equals })` and `computed(fn, { equals })`: `false` tells on every write, or pass a comparison; `shallow` and `deep` come from `fyrqo/store`.

`fyrqo doctor` checks a project's setup (Bun, old packages, installed version, unknown options, the Rust crate's release, generated types, `.env` files git would commit) and says how to fix each problem; `fyrqo info` prints versions, OS, adapter, backend and features for a bug report, without secrets.
