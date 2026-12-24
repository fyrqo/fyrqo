---
"fyrqo": patch
---

Changes (API): over WebTransport, a channel's answers and messages to a client can be of any size, as over WebSocket. `realtime.maxMessageBytes` (64 KB) limits what a client sends. It held for the server's side too: a larger answer ended the connection, and the caller got a 503 that said "Disconnected".
