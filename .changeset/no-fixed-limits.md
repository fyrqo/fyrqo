---
"fyrqo": minor
---

No fixed number holds a server back any more when it calls another one. An app whose requests each wait 50 ms for another
server answered 1,360 requests a second with 512 visitors, and answers 9,730 now, typically in 52 ms where it took 403 ms.

Changes (Requests): `server.fetch.connectionsPerHost` is `0` by default, which is no limit. It was 64, and further calls to
the same origin waited their turn.

**What to do:** set `server.fetch.connectionsPerHost` when a server that your app calls takes only so many requests at once.

Changes (Requests): the Rust server keeps every connection to another server for reuse until `server.fetch.idleMs` is
over. It kept 16 for an origin, and opened the others anew. `server.fetch.idlePerHost` still sets another number.

Changes (Servers): the workers of a server on Bun, and the Bun beside a Rust server, run more than 256 `fetch` calls at once,
Bun's own limit. A server with one process sets `BUN_CONFIG_MAX_HTTP_REQUESTS=65336` in its environment for that, as the
Dockerfile in the guide does.

Changes (Servers): on Node, Deno and Rust, as many new connections wait for the server as the system allows
(`net.core.somaxconn` on Linux). It was 511 on Node and Deno and 1,024 on Rust, and more at once had to try again a second
later. On a Unix socket the Rust server let 128 wait, and the next ones failed.
On Rust, more than 32 processors no longer share the counters of a request.
