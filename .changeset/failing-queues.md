---
"fyrqo": patch
---

A job queue that fails for one job no longer keeps the others from running.

Changes (Data): when the queue of the jobs fails for one job or one schedule, the others run, on both servers. They waited until it worked again. The Rust server also kept jobs that it had taken already, until their lease ran out. On a host without a runner, a queue that fails behind a request is told in the log, and the server goes on.
