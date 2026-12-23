---
"fyrqo": patch
---

Changes (Servers): a client that stays silent loses its connection after the limits of `server.limits`, on Bun as on Node, over HTTP/1.1, HTTPS and HTTP/2. Your handlers may take as long as they need, and a stream may be silent: neither is cut.

- **On Bun,** `keepAliveTimeout` (5 seconds) holds for every connection without a request. Before, it held only until the first request. `requestTimeout` (60 seconds) is new there. It is the longest pause in the middle of a request's body, and less than 16 KB a second counts as a pause.
- **On Bun, the admin port** (`server.admin`) has the same limits. A CPU profile of more than 10 seconds is no longer cut off there.
- **On Node over HTTP/2,** a connection without a request closes after `keepAliveTimeout`, and a body that stops halfway is given up after `requestTimeout`.
- **On Node,** a `headersTimeout` or `requestTimeout` under 30 seconds ends in time. Before, Node looked every 30 seconds.

**What to do on Bun:**

- Behind a proxy or load balancer, set `server.limits.keepAliveTimeout` higher than the time it keeps its connections open, for example to 75 when it keeps them for 60 seconds. Otherwise it may send a request just when the server closes the connection. A server on Node has always needed this.
- If your visitors upload over slow lines, raise `server.limits.requestTimeout`.

Bun takes up to 255 seconds for each.
