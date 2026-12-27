---
'fyrqo': minor
---

Changes (Rust runtime): the CPU reserve (`server.reserve`) costs a Rust server about what it keeps free. Near the limit a worker thread that is about to start a request sleeps for a fifth of a millisecond, now one thread and now another, and the others go on. Before, a limit let two or three quick requests run at once and the others wait for each other: a server kept a quarter of its CPU free for a reserve of a tenth, and each request cost a wake-up of another thread. Requests that compute for long have a limit on how many run at once, as before.
