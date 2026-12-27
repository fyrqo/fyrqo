---
'fyrqo': patch
---

On Bun 1.4, an endpoint that answers `new Response('a text')` without a `Content-Type` sends `text/plain;charset=utf-8`,
as it does on Bun 1.5. It went out as `application/octet-stream`, which browsers download instead of showing it.

Changes (Servers): on Bun 1.4 such an answer has its type in `headers` from the start, so `server.compression` compresses it
there too.

<!-- docs: none, nothing to write or to configure differently -->
