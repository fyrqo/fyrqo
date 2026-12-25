---
"fyrqo": patch
---

Changes (Requests): `fetchPublic` fails at once with `TypeError: fetch failed` when the other side answers with status 101, a switch to another protocol that nobody asked for. The TypeScript servers waited until `server.fetch.timeoutMs` was over, and on Bun a 101 without the headers of a switch was an answer. On the Rust server `fetchPublic` and `fetch` gave an answer with status 101, and they fail now too.
