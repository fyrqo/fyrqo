---
"fyrqo": patch
---

Changes (API): what a channel's connection keeps in the memory of a TypeScript server has a limit in both directions. `realtime.maxQueuedBytes` (1 MiB) now also counts the messages that wait for your handler. Above it a WebSocket is closed with code 1008, and a POST of an SSE client gets a 429. The client reconnects in both cases. The order of the messages stays.

On Node, a WebSocket that is closed gets the reason with the code, and the last messages arrive before the connection ends. When several pings of a client wait, only the newest gets an answer.

**What to do:** if your clients send many messages at once to a slow handler, raise `realtime.maxQueuedBytes`, or make the message an RPC and send the next one after its answer.
