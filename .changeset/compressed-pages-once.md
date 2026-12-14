---
'fyrqo': patch
---

The Rust server compresses a page many visitors get the same bytes of once, not on every request. Each brotli run
allocated about 1 MB of tables, which raised the server's peak memory under load by 9 MB (now 32 MB, as before).
A cached copy is keyed by a SHA-256 of the body, so it only ever stands for the same bytes, and an answer private
to one client (`Set-Cookie`, `Cache-Control: private` or `no-store`) is never kept.
