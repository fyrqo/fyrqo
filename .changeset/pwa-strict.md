---
"fyrqo": patch
"create-fyrqo": patch
---

Register the service worker of `pwa` under `securityHeaders({ preset: 'strict' })`, which every new app has: it goes through the `fyrqo` Trusted Types policy, which accepts the address of that worker and no other. Apps with `pwa` and the strict preset work offline from the next build on. With a `trusted-types` list of your own, keep `fyrqo` in it.

`bun create fyrqo --with pwa` and `fyrqo add pwa` now set an icon too, `public/favicon.svg`, with `@resvg/resvg-wasm` as a dev dependency: browsers offer to install an app only when it has one.

Changes (Apps): the build warns when `pwa` has no icon.

**What to do:** run `fyrqo add pwa` again in an app made before. Or set `icon`, or `pwa: { display: 'browser' }` for an app that only has to open offline.

Changes (Apps): an app with a PWA has another inline script to register its worker (`<script>if("serviceWorker"in navigator)…`).

**What to do:** nothing. If you wrote its hash into a Content-Security-Policy yourself, write the new one.

A page whose text shows something like `(//[a-z])` no longer stops the worker from installing.
