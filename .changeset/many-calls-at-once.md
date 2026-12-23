---
"fyrqo": patch
---

Changes (API): a channel's client that makes many calls at once gets every answer, however large they are and however slow its network is. Until now its connection was closed when more than `realtime.maxQueuedBytes` (1 MiB) of answers waited for it. Now its next message waits while more than half of that is still to be sent to it. This holds for WebSocket, SSE and WebTransport, on both runtimes. What other visitors send to a client has the same limit as before.
