---
"fyrqo": patch
---

A text with several SQL statements is refused by SQLite on the TypeScript runtime too.

Changes (Data): on the TypeScript runtime, `ctx.db.run()`, `ctx.db.query()` and `ctx.db.batch()` on SQLite throw when a text has a second statement. SQLite ran the first one only, and the call reported success. The Rust runtime threw already, and its message says the same now.

**What to do:** where your code gives a schema file to `ctx.db.run()`, give each statement to `ctx.db.batch()`.
