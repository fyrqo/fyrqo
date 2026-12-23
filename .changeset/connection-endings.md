---
"fyrqo": patch
---

A Rust channel handler that panics answers its own message with a 500, as a handler that throws does on the TypeScript runtime. The connection stays open and `presence()` stays right on every transport. Before, the visitor's WebSocket broke and left them in their rooms, and a WebTransport listener stopped for everybody. A `join` that panics refuses its connection, a `leave` that panics still ends it, and `Listener::run` returns only at shutdown.
