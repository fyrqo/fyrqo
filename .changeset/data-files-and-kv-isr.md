---
'@fyrqo/data': minor
'@fyrqo/server': minor
'@fyrqo/router': minor
'@fyrqo/spec': minor
'@fyrqo/config': minor
'fyrqo': minor
---

`ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
