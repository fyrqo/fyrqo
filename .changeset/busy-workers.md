---
"fyrqo": patch
---

Health checks are answered while a server with fewer workers than cores has more requests than it can serve.

Changes (Servers): on a machine with more cores than `server.workers`, as with `FYRQO_WORKERS=1` on a Kubernetes node without a CPU limit, `server.reserve` never acted. A health check waited behind all the other requests, more than a second beside 60 visitors who ask one worker for pages of 25 ms, and Kubernetes restarted the busy pod. The server now also measures whether its workers are busy and late. When they answer nobody for more than a tenth of a second, requests start one after the other, and a health check goes before the next one: in the same case it takes 10 to 50 ms. When that is not enough, fewer requests run at once.

Changes (Servers): on such a server at most `server.queue` requests (1024) wait then, and the next ones get `503` with `Retry-After`. They waited without a limit before.
