---
"fyrqo": minor
---

Each result of `ctx.db.batch()` has the `rows` of its statement, on SQLite and D1, on the JavaScript and Rust servers (RFC 0058). Several lists are one trip to the database: `const [orders, open] = await ctx.db.batch<[Order, Count]>([…])`, then `orders.rows`. A `RETURNING` gives its rows too.

Changes (Data): a result of `ctx.db.batch()` has one more field, `rows`.

**What to do:** nothing in an app. A database driver of your own with a `batch` returns `rows` in each result, `[]` for a statement without any. `databaseConformance` checks it.
