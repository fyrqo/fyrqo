---
"fyrqo": patch
"create-fyrqo": patch
---

Register the service worker of `pwa` under `securityHeaders({ preset: 'strict' })`, which every new app has: it goes through the `fyrqo` Trusted Types policy, which accepts the address of that worker and no other. Apps with `pwa` and the strict preset work offline from the next build on. With a `trusted-types` list of your own, keep `fyrqo` in it.

`bun create fyrqo --with pwa` and `fyrqo add pwa` now set an icon too, `public/favicon.svg`, with `@resvg/resvg-wasm` as a dev dependency: browsers offer to install an app only when it has one. Run `fyrqo add pwa` again in an app made before. The build warns when `pwa` has no icon. Set `icon`, or `pwa: { display: 'browser' }` for an app that only has to open offline.

A page whose text shows something like `(//[a-z])` no longer stops the worker from installing.
