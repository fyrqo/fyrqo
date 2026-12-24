---
"fyrqo": patch
---

The Node host does what Bun and the Rust server do.

Changes (Servers): on Node, `realtime.maxMessageBytes` counts for a channel's WebSocket also above 64 KB. A larger message ends the connection with code 1009, as on the Rust server, and the client tells `onError` with status 413. It connected again and said nothing.

Changes (Servers): on Node and the Rust server a WebSocket whose client is out of reach is closed after about two minutes, as on Bun: a silent client gets a ping before. One on a slow network that still takes what waits for it stays connected. Before, the session of a client out of reach stayed, and stood in `presence`, until the server stopped.

Changes (Servers): on Node a request with an offer of another protocol, such as `Upgrade: h2c`, gets its answer, and so do the next ones on its connection. The connection was closed without one.

Changes (Servers): over HTTP/2 on Node an answer without a body ends with its headers, and an endpoint hears of a visitor who leaves before the answer (`request.signal`).
