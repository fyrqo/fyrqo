---
'@fyrqo/server': patch
---

A WebSocket upgrade (a 101 response, with `webSocket` on Workers) returned or thrown from a hook, action or channel now passes through header rules, CORS and hook headers untouched instead of being copied, which lost its socket.
