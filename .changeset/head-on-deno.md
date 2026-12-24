---
"fyrqo": patch
---

Changes (Servers): on Deno, the server's own answers to `HEAD` (a health check, an app that throws) have no body, as on the other hosts. Over HTTP/2, a client goes on with its other requests after one.
