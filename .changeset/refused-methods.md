---
"fyrqo": patch
---

Changes (Requests): a `TRACE`, `TRACK` or `CONNECT` request gets a 405 from the TypeScript servers on Bun and Deno and from the Rust server, as on Node, and the app is not asked. Nor is it for a method in lowercase (`get`): that is a 501 on Bun 1.5, on Deno and from the Rust server, a 400 on Node, and Bun 1.4 closes the connection. On Deno such a request was a 500 behind a trusted proxy that names another host or `https`.
