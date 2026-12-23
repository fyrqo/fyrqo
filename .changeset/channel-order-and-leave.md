---
"fyrqo": patch
---

Changes (API): the end of a channel's connection, on every host. What a client sent before it left is handled first, in its order, and then `leave` runs, once for each connection that `join` let in. Before, messages were dropped when the client left, and a visitor who left while `join` ran, or on the Rust server before their WebSocket was open, never got their `leave`.

Changes (API): over SSE, the messages of one client arrive in the order it sent them, also when a network delays one of its requests. The Rust server answers such a request at once, as the others do. Before, it answered when the handler was done.

On the Rust server, a slow client no longer stops its own handlers, and a ping is answered while a handler runs.

On Cloudflare Durable Objects, a client that closes its WebSocket without a code is answered. Before, it waited for the answer and then got the code 1006.

Changes (API): a connection may get one message larger than `realtime.maxQueuedBytes`, such as all that a board holds. Before, the server closed the connection, the client connected again, and so on for ever. When more than that waits for a client already, the next message closes the connection, and the log says so once.

Changes (API): `presence()` on the Rust runtime in a Cloudflare Durable Object says who is in the room. Before, it was always empty.
