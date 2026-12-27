---
'fyrqo': minor
---

A handler that takes what it uses from the context in its parameter is compiled to Rust: `export const GET = ({ cookies, session, request, kv }) => …`. Such a handler stayed JavaScript until now, which Bun ran beside the Rust server, and only `(ctx) => …` was compiled. Taking `params`, `url` or `locals` by name no longer makes a copy of the whole context.
