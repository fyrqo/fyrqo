---
"fyrqo": patch
---

The cache of routes with `revalidate` lets go of pages that are gone, and refreshes only what is asked for.

Changes (Servers): when the refresh behind an old copy finds a 404, a 410 or a redirect, the copy of the page or endpoint ends, and the next visitor gets that answer. The old copy was served for up to a day more, and each try was logged as an error. Any other error, such as a 503, still keeps the copy.

Changes (Servers): `revalidate: { every }` refreshes a copy on its timer only when it was asked for since its last refresh. Every address ever asked for, with each query string, was rendered again on each turn. The first request after a pause gets the old copy and starts the refresh, as with `after`.

**What to do:** where `every` stands for how old a page may be, also after an hour without visitors, say so with `stale`: `{ every: 60, stale: 300 }` serves no copy that is older than six minutes. Without it, that first visitor can get a copy that is up to a day old.

Changes (Servers): after `revalidateTag`, the server that ran it serves no older copy with that tag from its store. A store that held more copies than `maxEntries` of the cache plugin (500) went on giving those the server had forgotten.

Changes (Servers): when a route with `revalidate` gives an answer that cannot be shared (its loader sets `Cache-Control: no-store` while data is missing, say), the next answer that can be shared goes into the cache. Each visitor got a render of their own for as long as a copy is fresh, and with `tags` alone until the server was started again.

Changes (Servers): the headers that a hook sets with `ctx.setHeader` are on no answer from the shared copy, as before 0.22.0 and as the guide says. `RateLimit` and `RateLimit-Policy` still are.

Changes (Servers): on the TypeScript server, `ctx.request.url` in the loaders of a route with `revalidate` is the address that names the copy, as on the Rust server: with the slash at the end that `trailingSlash` gives it, and `/news` where a visitor wrote `/%6eews`. It was the address as the first visitor wrote it.

Changes (Servers): when a plugin's `derive` cannot do without a visitor, the log says once for each route that it is not cached, not once for each request.
