---
"fyrqo": patch
---

A page or endpoint with `revalidate` that a guard protects is now cached by your server alone. Its answers say `Cache-Control: private, no-cache`. Before, they let CDNs and proxies keep one too. This holds for a `guard` or a `before` hook (the route's own, a layout's, the app's), a plugin with a `before`, and an endpoint that names a credential (`security`, `api.defaultSecurity`). The guard runs for every request, as before, and your server still answers from its copy.

**What to do:** purge the CDN in front of your app once, when you deploy this version. If such an answer is for everybody, export the `cache` that `fyrqo build` and `fyrqo routes` print for the route. A PWA no longer keeps these pages for offline use, unless they say so with `cache`. A check in `handle` is not counted, so refuse the visitors of a cached route in a `guard`.

The render that everybody shares is now the same in `fyrqo dev`, in production and on both runtimes. It has what plugins add to `ctx` with `derive`, and the host's part of `ctx.platform` (`env`, `waitUntil`, timers). It has nothing of the visitor who caused it: no header, cookie, address or `locals`. What you may notice:

- `fyrqo dev` renders these routes without the visitor too. A page that reads a cookie or `ctx.session` now shows there what it always gave in production.
- A plugin whose `derive` needs a visitor leaves the route uncached, and the log says so.
- On the Rust runtime, what a loader, a handler or a method's `before` throws in this render is every visitor's answer, as on the TypeScript runtime. Before, the route was rendered a second time, for that visitor alone. So a check of the visitor in `route({ before })` belongs in the endpoint's `guard`.
- A cookie, `private` or `no-store` that an endpoint sets through `ctx` keeps its answer out of the cache. Other headers it sets that way stay with the copy.
- The `cache` of an endpoint no longer replaces a `Cache-Control` that its handler or a hook set with `ctx.setHeader`.
- `ctx.platform.waitUntil` works in `fyrqo dev`.
