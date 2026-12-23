---
"fyrqo": patch
---

`ctx.platform` has types for what Fyrqo's servers pass.

Changes (Requests): `ctx.platform.clientAddress`, `ctx.platform.requestId` and `ctx.platform.trace.traceparent` need no cast in TypeScript. The guide names them, and they were type errors. Each may be `undefined`, since another host passes its own values. `createContext` of `fyrqo/test` takes any `platform`.
