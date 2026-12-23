---
"fyrqo": patch
---

`ctx.kv`, `ctx.db` and named stores that share a SQLite file no longer hold up the whole server while one of them writes. A write that meets an open transaction waits for its turn, at most five seconds as before, and other requests go on meanwhile. `ctx.kv` reads don't wait, now on the Rust runtime too. Several processes can open a new file at the same moment.

An expired `ctx.kv` key stays in the file until a later write removes it; `get` still answers `null`. A `ctx.kv` write made inside a `ctx.db` transaction on the same file fails after five seconds, as before (`database is locked`). Make it after the transaction, or give `ctx.kv` a file of its own.

When SQLite ends a transaction itself, on a full disk for example, `ctx.db.batch` and `ctx.db.transaction` now report SQLite's own error ("database or disk is full") instead of the failed rollback after it.
