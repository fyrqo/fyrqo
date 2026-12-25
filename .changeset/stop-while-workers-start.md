---
"fyrqo": patch
---

Changes (Servers): a TypeScript server with several workers that is stopped while they still start ends at once with exit code 0, as for any other stop. Now and then it waited until `server.shutdown.timeout` was over and ended with code 13 on Node, or it ended with code 1 and "a worker stopped (SIGTERM) before the server listened". A worker that a signal ends by itself during the start is replaced when another worker listens within a quarter of a second. When none does, the start still ends with code 1.

Changes (Servers): a TypeScript server with several workers goes on when a worker ends in the moment in which it opens its port. Such an end could stop the whole server, with "write EPIPE" in the log and exit code 1.
