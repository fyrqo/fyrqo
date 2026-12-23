---
"fyrqo": patch
---

Rate limits and requests with an `Idempotency-Key` work with what Workers KV can do. KV takes one write per second to a key and refuses the others. With `data.kv` on `cloudflare-kv`, that made four of five quick requests to a limited route a 500, and a quick `POST` with a key a 500 although it had run.

- A count that `ctx.kv` cannot store never fails a request, with any store. The server then goes by what it counted itself.
- Requests to a limited route no longer wait for each other on Workers KV, or on your own TypeScript store without an `increment`.
- The answer of a handler reaches its client also when `ctx.kv` cannot keep it for a repeat.
- A handler that the host ended on its way no longer blocks its key until the server restarts. A repeat gets a 409 for five minutes, and then it runs again.
- `fyrqo build` and `fyrqo dev` say when an app on Workers KV uses `rateLimit`, `idempotent` or `verifyWebhook()` with `ctx.kv`: KV cannot count exactly. The [Cloudflare guide](https://www.fyrqo.com/docs/cloudflare#exact-counts) shows a store that can, and Cloudflare's rate limiting binding.

Changes (Data): while `ctx.kv` fails, a route with a rate limit answers, and each server counts for itself. The log says so once. Before, every request to such a route was a 500. If a limit has to hold whatever happens, watch for that line.

Changes (Data): a running request with an `Idempotency-Key` is noted under `fyrqo:idem-run:` in `ctx.kv`; the answers stay under `fyrqo:idem:`. While servers of the last version and of this one share a store, one of the last version does not see that a new one is still running a request.
