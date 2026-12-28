---
"fyrqo": patch
---

Changes (Servers): new visitors no longer wait for seconds on a busy Node server. Node takes one new connection from a socket in a turn of its event loop, so on Linux each process has several sockets for its port now (Node 23.1 and later).

- With 3,000 visitors at once on four processors, the slowest 1% of the requests took 0.4 seconds. They took 3 seconds before, with the same number of requests per second.
- The port must be free at the start, also when another server of the same user would share it.
