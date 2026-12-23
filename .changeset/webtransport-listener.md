---
"fyrqo": patch
---

The native Rust WebTransport listener limits what a client can hold before the app admits it. It has one `handshake_timeout` for everything from its first packet to its open stream, and 64 KiB in seven streams at most. Then the listener closes the connection.

Changes (Rust): `max_sessions` of the native Rust WebTransport listener counts connections, from their first packet to their end, so one that has no session yet, or whose `leave` still runs, counts too.

**What to do:** raise it if you had set it to the exact number of visitors.

An admitted client can have 1 MiB of messages waiting for a slow handler, and the rest waits at the client. When a client goes away or the listener stops, the messages that have arrived still have as long as a handshake to be handled, and then `leave` runs. Before, a handler or `leave` could be cut off in the middle.

A client that ends its stream still gets the answers to its last calls, from the listener and from `fyrqo_server::webtransport::serve` in a host of your own. `serve` then returns `Ok`. It used to be an `UnexpectedEof` error.

`Listener::run` returns an error when its socket fails. It used to panic.
