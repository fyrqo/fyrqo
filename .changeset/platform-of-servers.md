---
"fyrqo": patch
---

`ctx.platform` has types for what Fyrqo's servers pass.

Changes (Requests): `ctx.platform.clientAddress`, `ctx.platform.requestId` and `ctx.platform.trace.traceparent` need no cast in TypeScript. The guide names them, and they were type errors. Each may be `undefined`, since another host passes its own values. `createContext` of `fyrqo/test` takes any `platform`.

**What to do:** `tsc` may say now that `Platform` has no properties in common with a type of yours. That is so where you hand `ctx.platform` to a function that takes `{ env?: Env }`, and have not declared `env`. Declare once [what your host passes](/docs/server-and-browser-code#environment-variables).
