---
"fyrqo": patch
---

Jobs that wait under a name the app no longer has are told, and do not wait for good.

Changes (Data): when a job is renamed or removed while some of its jobs wait in the queue, the log says how many wait, at the start of a server and once an hour. Seven days after its time such a job becomes a dead letter: `ctx.jobs.failed()` lists it and `handleError` hears of it. They waited for good without a word.

**What to do:** if two projects keep their jobs in one database, give each project a database or a schema of its own. Each of them now tells of the other's jobs that wait, and makes dead letters of those that have waited for seven days. Named apps with the same `data.db` know each other's jobs.
