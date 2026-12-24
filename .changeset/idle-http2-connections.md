---
"fyrqo": patch
---

Changes (Servers): the Rust server closes an HTTP/2 connection that had no request for `server.limits.keepAliveTimeout` (5 seconds), as it does over HTTP/1.1. Every open tab kept its connection for hours. A browser opens a new one with its next request.

**What to do:** where a proxy in front of the Rust server speaks HTTP/2 to it, set `keepAliveTimeout` higher than the time the proxy keeps its connections.

Changes (Servers): the Rust server opens as many files at once as its system lets it, as Node and Bun do. Linux gives a program 1024 at first, which was the limit on visitors at the same time. When the server can accept no more connections, the log says so and what to do, once a minute. It said nothing while new visitors waited.
