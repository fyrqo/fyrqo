---
"fyrqo": patch
---

A loop of SQLite statements lets the other requests in on the TypeScript runtime.

Changes (Data): on the TypeScript runtime, requests are answered while a job or a handler awaits many statements on SQLite in a loop (`ctx.db` or `ctx.kv`). Nothing else ran in that process until the loop was done, and its health checks failed.
