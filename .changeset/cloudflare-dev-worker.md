---
'@fyrqo/adapter-cloudflare': minor
'fyrqo': minor
---

`fyrqo dev` on Cloudflare runs `src/worker.ts` in a local Worker under `wrangler dev` (it needs Node.js on `PATH`): Durable Objects and Workflows answer your loaders, queue messages reach `queue`, and `POST /_fyrqo/dev/scheduled?cron=…` runs `scheduled`.
