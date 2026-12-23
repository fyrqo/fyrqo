---
"fyrqo": patch
---

Channels open over WebSocket on Deno also in an app that has CORS.

Changes (Hosts): on Deno, an app with `backend.cors` opens its channels over WebSocket. The server read the request once more after the upgrade, which Deno refuses, so each connection ended with an error and a client had only the transports without a socket. The answer to a WebSocket carries no CORS headers any more, from either runtime: browsers do not look at them.
