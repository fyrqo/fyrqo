---
"fyrqo": minor
---

Webhooks that follow the Standard Webhooks specification, on both runtimes (RFC 0019). `sign(payload, secret)` from `fyrqo/server` returns the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers for a delivery. `verifyWebhook(request, secret)` checks the signature (constant time, several signatures, a list of secrets for rotation), the timestamp's window (`tolerance`, 300 s by default) and replays (in memory, bounded, or `store: ctx.kv`), returns `{ id, timestamp, body, payload }`, and throws a `400`, `401` or `409` `HttpError` otherwise. `api.webhooks` lists the events an app sends in the OpenAPI document's `webhooks`, with their payload schemas, and types them as `ApiWebhooks` in `fyrqo/client`.
