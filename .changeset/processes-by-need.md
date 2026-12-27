---
'fyrqo': minor
---

The code that stays JavaScript beside a Rust server, or behind a server in Duoryn, gets more processes when it needs them. `backend.processes` is `'auto'` now: one process of Bun runs, and another starts each time that those that run are busy with computing while more calls wait, up to the processors the server uses. An endpoint that makes 41 KB of JSON in JavaScript answers twice as many requests a second with 4 processors. Calls that only wait for a database or another server need no further process, and neither does an app that few people use.

Changes (Servers): with the Rust runtime, `backend.processes` is `'auto'` and no longer `1`, so busy JavaScript can run in several processes. Each has the app's modules, and what they keep, for itself, as with several `server.workers` on Bun.

**What to do:** set `backend.processes: 1` when a module of yours that stays JavaScript keeps something that all visitors share, such as a counter or a list in a variable. `ctx.kv`, sessions and rate limits need nothing: the Rust server has them.
