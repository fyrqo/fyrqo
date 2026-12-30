---
"fyrqo": patch
---

On Duoryn, a route file may hand on what another file has: `export { list as GET } from '../features/orders.ts'`, `export { load as loader } from …` and `export { AccountPage as default } from …`. And a function that gets `ctx` may read the body of the request, as in `const order = await orderOf(ctx)`, when a request reads it once. Such routes were answered by the JavaScript.
