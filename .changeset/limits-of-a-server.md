---
'fyrqo': minor
---

Changes (Servers): `server.limits.requests` is the number of requests that run at once, in each TypeScript worker or in
the Rust server. More wait in `server.queue`, and past that they get the busy 503. Health checks are answered at once. The
default is no limit.

Changes (Servers): `server.limits.connections` is the number of connections open at once, on Node and the Rust server.
One more closes the connection that was idle for the longest, and gets a 503 when none is idle. With it the default of
`keepAliveTimeout` is 75 seconds, longer than proxies keep their connections, and not 5.

Changes (Servers): a visitor who leaves while the request waits in `server.queue` makes room for the next one, and on the
TypeScript server nothing runs for them any more. (On Deno and the Rust server a visitor who leaves in the middle of an
upload is only missed when the app reads it.) Who still waits when the time of a stop is over gets a 503 and not a
connection that breaks.
