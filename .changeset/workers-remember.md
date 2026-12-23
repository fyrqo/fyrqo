---
"fyrqo": patch
---

Changes (Servers): a built TypeScript server runs one process per core, and each has its own memory. When it starts more than one,
it now names everything your app keeps there, with the setting that shares it: also idempotency keys, webhook deliveries
that `verifyWebhook()` has seen, sessions with `store: 'kv'`, a SQLite database without a file, and stores with
`scope: 'app'`. Before, it named only the response cache, `ctx.kv`, rate limits, channels and jobs.

**What to do:** if your app has a route with `export const idempotent`, or receives webhooks, share `ctx.kv` between the
processes: `data: { kv: { driver: 'sqlite', path: 'state.db' } }` in `fyrqo.config.ts`, and `{ store: ctx.kv }` in
`verifyWebhook()`. Until then a retry that reaches another process runs again, and a copied delivery passes there.

The start no longer warns about a driver that you brought yourself in `src/hooks.ts`.
