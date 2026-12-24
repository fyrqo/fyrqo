---
"fyrqo": patch
---

A SQLite database that exists keeps its journal mode.

Changes (Data): `ctx.db` and `ctx.kv` on SQLite give WAL mode to a file that they make, and leave the mode of every other file alone, on both runtimes. They changed it in every file they opened, for good. So a copy of `app.db` made while the server ran lacked the latest data, and a database that can only be read did not open. A file that has WAL mode already keeps it. The guide says [how to back one up](/docs/storage#the-files-of-a-sqlite-database).

**What to do:** where reads of an older database should not wait for its writer, run `sqlite3 data/app.db "PRAGMA journal_mode = WAL"` once.
