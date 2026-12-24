---
"fyrqo": patch
---

The Rust server keeps a silent connection for all of `server.limits.keepAliveTimeout`.

Changes (Rust): the server closed a connection between two requests after `headersTimeout` (30 seconds) at the latest, also when `keepAliveTimeout` was longer. So the 75 seconds that the guide gives for a load balancer that keeps its connections for 60 did not help, and now and then a visitor got a 502. Now `keepAliveTimeout` alone counts there, as on Node.

Changes (Rust): `0` in `headersTimeout`, `requestTimeout` or `keepAliveTimeout` is no limit, as on Node and Bun. The Rust server took it as no time: it answered no request, refused uploads that did not arrive at once, or closed each connection after one answer.

**What to do:** if your Rust server has `keepAliveTimeout: 0` so that each connection closes after its answer, set `1`.
