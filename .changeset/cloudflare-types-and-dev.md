---
'@fyrqo/adapter-cloudflare': minor
'fyrqo': minor
---

Cloudflare bindings are typed and work in dev (RFC 0003):

- `fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your `wrangler.jsonc` and write `.fyrqo/types/cloudflare.d.ts`, so `ctx.platform.env.DB` is a `D1Database` in loaders, actions, endpoints, hooks and channels, with the binding types imported from `@cloudflare/workers-types` (no runtime globals next to the DOM lib). Without wrangler, `platform.env` is a plain record and one line says what to install. `wrangler` and `@cloudflare/workers-types` are optional peer dependencies.
- `fyrqo dev` gives loaders real local bindings (KV, D1, R2, queues, vars, `.dev.vars` secrets) through Wrangler's `getPlatformProxy()`, kept across rebuilds, restarted when `wrangler.jsonc` changes, and stopped on exit. Data is kept in `.wrangler/state`, shared with `wrangler dev` (`dev.persist` to change it).
- Adapters can provide `types` and `devPlatform` hooks.
