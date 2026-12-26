---
'fyrqo': patch
---

`ctx.clientAddress` is `undefined`, as on Bun, when a server in Duoryn listens on a local socket. It was an empty text.
