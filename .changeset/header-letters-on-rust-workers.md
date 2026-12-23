---
"fyrqo": patch
---

A Rust Worker on Cloudflare takes letters outside ASCII in headers and cookies. A request with the cookie `city=Zürich`, or an answer with the file name `café.pdf` in `Content-Disposition`, was a 500. Now both work as on the TypeScript runtime, which reads and writes header text as UTF-8 on Cloudflare.

On the Rust runtime on every host, such a header was also empty in a page from the cache and in the answer to a repeated `Idempotency-Key`. Now it is the same as in the first answer.

Changes (Rust): a Rust Worker answers requests with letters outside ASCII in a header or a cookie, which were a 500 before.

**What to do:** if you wrote the Worker's `fetch` function yourself, take `fyrqo_worker::Incoming` in place of `worker::HttpRequest`. The old type still works, but fails for such a request.
