---
"fyrqo": patch
---

Changes (API): a call of the typed client with `retry: backoff()` is tried again when the connection fails or the `timeout` ends in the middle of the answer. Until now it failed at once when the headers had come. As before, that goes for methods that are safe to send again and for calls with an `Idempotency-Key`. A `retry` of your own is asked about such an answer too: it gets the 2xx `response` and the `error`.
