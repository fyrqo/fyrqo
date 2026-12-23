---
"fyrqo": patch
---

`close()` on a channel connection lets what was sent arrive. Over WebTransport the last messages could be lost, and Chrome could crash the tab. Now the client ends its stream, and the session once the server has taken the last message. A server that takes nothing for 5 seconds is left. Over SSE, POSTs on their way were cancelled: now they reach the server first. `close()` still returns at once, so an app that waited before it can drop the wait.

Closing a connection that is not open yet ends the attempt on every transport, `onState` hears `closed` once, and no event is delivered after `close()`.

A burst larger than WebTransport's queue limit loses nothing: what the stream took arrives and is answered, and the rest leaves over the next connection. For that, `acceptWebTransport` writes the last answers before it ends the stream of a client that sends no more.
