---
"fyrqo": patch
---

A server that stops ends its channel connections first, each with the channel's `leave`.

Changes (Servers): a stop closes every connection to the channels of `src/channels` at its beginning, a WebSocket with code 1001, and `leave` has run for each of them before `onStop` does. The clients reconnect to the new instance at once. Bun, Node and Deno kept them until `server.shutdown.timeout` was over and then ended before `leave` had finished, and the Rust server cut its WebSockets without a `leave`: visitors stayed in what the app stores of who is online. A server with open channels now stops as soon as its other work is done.

Changes (Servers): on Node, a connection whose answer began before the stop is closed when that answer has ended. It was kept for its next request, which held up the stop.
