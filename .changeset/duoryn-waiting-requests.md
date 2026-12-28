---
"fyrqo": minor
---

A server in Duoryn holds no worker for a request that waits. It takes 1,000 open streams at once, where it took 224 before,
and answers its own endpoints beside them as fast as without them.

Changes (Servers): `fyrqo build --runtime duoryn` needs Duoryn 0.17.0 or newer. With an older compiler the build stops and
says so. Functions in `.duo` files on the other runtimes need no newer one.

Older ones can alter some bytes of an answer that comes in parts, when a visitor takes it slowly.

**What to do:** get the portable edition of 0.17.0 and name it in `duoryn.compiler`, also in your CI.

Changes (Servers): with `--runtime duoryn`, `duoryn.workers` is how many requests can compute at once. Requests that wait
for the JavaScript come on top, as many as `duoryn.waiting` says. Before, each of them held one of the workers, and the 225th got a
503. Each one that waits takes about 135 KB, so a server with many slow requests or open streams uses more memory.

Changes (Servers): with `--runtime duoryn`, an endpoint that Duoryn answers and that takes longer than
`server.limits.requestTimeout` gives a 504. It was a 500. A stream may stay open for a day, where it ended after an hour.

Changes (Servers): with `--runtime duoryn`, the JavaScript or the Rust server behind the program gets all headers of a
request. Before, it got the common ones and those whose names stood in the code of the app.

Changes (Servers): with `--runtime duoryn`, the headers of one answer take up to 32 KB, where it was 8 KB. The 502 for an
answer with more has none of them. Before, it could have some, cookies included.

Changes (Servers): with `--runtime duoryn`, `server.limits.bodyBytes` counts up to 1 GB. It was 256 MB at most.
