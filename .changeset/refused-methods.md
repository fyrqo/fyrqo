---
"fyrqo": patch
---

Changes (Requests): a `TRACE`, `TRACK` or `CONNECT` request gets a 405 from the TypeScript servers on Bun and Deno and from the Rust server, as on Node, and a method in lowercase (`get`) a 501; the app is not asked. On Deno such a request was a 500 behind a trusted proxy that names another host or `https`.
