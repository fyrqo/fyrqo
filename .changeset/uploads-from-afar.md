---
"fyrqo": minor
---

Large uploads over HTTP/2 from far away are many times as fast, and calls of Duoryn functions have no fixed limit any more.

`server.limits.unreadBytes` (8 MiB) is how much one HTTP/2 or HTTP/3 connection may send before the app has read it, on Node
and the Rust server. An upload sends no more than this in the time of a way there and back. Node took 64 KB, so 10 MB
needed 153 such ways: 7.8 seconds for a visitor 50 ms away. In the same test, where a program delays the connection, it is
0.2 seconds now. On a real line it takes longer, as a new connection only gets to its full speed by and by. The Rust server
took 1 MiB for one request.

Changes (API): any number of calls of `.duo` functions can wait for a free process. The 1,001st failed with the error
that 1,000 `calls of Duoryn functions wait already`. `server.limits.requests` limits the requests of a server.
