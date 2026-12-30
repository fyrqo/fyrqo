---
"fyrqo": minor
---

Changes (Servers): `bindings: { DB: './src/db.ts' }` in the config puts an object of a package or of the app into `ctx.platform.env` on every host, typed by `fyrqo sync`. Loaders, endpoints, hooks and jobs get it.

A package can bring such an object in Duoryn as well (`fyrqo.native` in its `package.json`). A server in Duoryn then calls it itself, and the routes that use it no longer go to the JavaScript.
