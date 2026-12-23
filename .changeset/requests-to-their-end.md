---
'fyrqo': patch
---

Changes (Rust): the Rust server no longer stops a request that may change something when its visitor leaves, over HTTP/1.1, HTTP/2 and HTTP/3. Before, a closed tab or a double click could end an action between two writes. Now such a request runs to its end, as on the TypeScript servers. `GET`, `HEAD` and `OPTIONS` requests without an `Idempotency-Key` still end with their visitor, and so does a request that still waits in `server.queue`.

**What to do:** if you want a limit for a handler, give its route a `timeout`. A request with an `Idempotency-Key` is no longer cut with a `504` after `server.limits.requestTimeout`, which is the time to receive a request.

- A body that breaks off no longer counts as "no body", so a handler with an optional typed body does not run on it. A body that takes longer than `requestTimeout` gets a `408` instead of a `500`. Neither is reported to `handleError`.
- A graceful stop waits for these requests too, within `server.shutdown.timeout`.
- One connection runs 200 of them at once at most. More wait for a free place.
