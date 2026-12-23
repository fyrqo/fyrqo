---
'fyrqo': patch
---

Changes: `ctx.db` has the type of the driver your config names. With `sqlite` it has `batch()` and `transaction()`, with `d1` it has `batch()`, so the `!` after them can go. The databases of `data.dbs` have the types of theirs. `AppDatabase` (`fyrqo/server`) is the type for a function of yours that takes `ctx.db`.

**What to do:** nothing, unless a test gives `createContext()` a stand-in for the database: TypeScript now wants the methods your driver has.
