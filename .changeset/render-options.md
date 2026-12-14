---
'fyrqo': minor
---

Render options: pages and `GET` endpoints take `prerender`, `revalidate` and `cache`, each a plain value or an
object, on both runtimes. `prerender` is `true` or `{ entries: () => [...] }`. `revalidate` is seconds or
`{ after, every, stale, tags }`: `every` refreshes a copy on a timer on `fyrqo/serve` and `fyrqo-server` (serverless
hosts get a build warning naming the route), `stale: false` never serves a stale copy, and `tags` are what the new
`revalidateTag()` drops. `cache` is a string, `false` (`no-store`) or `{ public, private, noStore, noCache,
mustRevalidate, immutable, maxAge, sMaxAge, staleWhileRevalidate }`, and wins over the header `revalidate` derives.
A `GET` endpoint's answer is cached like a page's, apart from a page at the same URL. A route with both `prerender`
and `revalidate` starts its cache with the copy the build rendered, then refreshes it on its schedule. A response
that sets a cookie or says `private`/`no-store` is never stored. See
[Rendering modes](https://www.fyrqo.com/docs/rendering#cached-and-refreshed-revalidate).

**Upgrading:**

- `export const entries = () => [...]` next to `prerender = true` becomes
  `export const prerender = { entries: () => [...] }`. The old export stops the build and says so.
- `app.isr` is gone, and the config names the new keys: `isr.staleWhileRevalidate` is `app.revalidate.stale`,
  `isr.serveStale: false` is `app.revalidate: { stale: false }`, and `isr.store`, `isr.maxEntries` and
  `isr.maxHosts` are `app.cache: { store, maxEntries, maxHosts }`.
- A `CacheStore` passed as `app.cache` goes in `app.cache.store`. A store object in `fyrqo.config.ts` never reached
  the built server (the options reach it as JSON); the build now says so: pass it to `createApp` instead.
- Workers KV entries are under `cache:` (`app.cache.store.prefix`), not `isr:`: the old copies are rendered again.
