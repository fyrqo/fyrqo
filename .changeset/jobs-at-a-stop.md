---
"fyrqo": patch
---

A stop keeps a second for the jobs it cuts off and for `onStop`.

Changes (Data): a job that outlives `server.shutdown.timeout` goes back to the queue before the server ends, a second earlier than so far, and another instance takes it at once. With a database over a network it stayed locked for its whole `timeout` and 30 seconds more, and lost an attempt at each deployment. On the TypeScript runtime its `ctx.signal` is aborted then, and how it ends on the old server no longer counts. An error there could end the run of the other instance.

Changes (Servers): requests and jobs that take longer than a stop leave `onStop` the last second of `server.shutdown.timeout`, or half of a timeout below two seconds. It had no time then, and the log said that it did not finish. A server started with `--jobs only` ends within the timeout too: `onStop` could take as much again.
