---
'fyrqo': minor
---

The Cloudflare adapter has two more options:

- `worker`: the Worker module (queues, crons, Durable Objects), relative to `srcDir`. Default `worker.ts`. Messages name the file in use.
- `maxGzip`: Rust Workers: the gzip size over which the build warns. Default 3 MiB, the free plan's limit; set `10 * 1024 * 1024` on a paid plan.

An adapter can now name files that run only on the server (`serverOnly`); the build fails when browser code imports one. `src/worker.ts` is guarded this way when the Cloudflare adapter is set, and no longer in apps that deploy elsewhere.
