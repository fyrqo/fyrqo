---
"fyrqo": patch
---

`fyrqo/test/dom`: a WebSocket that a test opens to a server it has started is no longer refused as one of another site. The DOM's own `WebSocket` replaced that of Bun and named `http://localhost` as its origin. It is Bun's now, as `fetch` was already.
