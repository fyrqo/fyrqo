---
"fyrqo": patch
---

Named apps with one job database run their own jobs, also when two of them have a job of the same name.

Changes (Data): two named apps with one `data.db` and `jobs.driver: 'database'`, each with a `jobs/cleanup.ts` of its own, took each other's work. A schedule ran in only one of them, and a job that one app had sent could run in the other. In the queue, the name of such a job now has the app in front (`billing/cleanup`), and so has the lock of its schedule. The TypeScript and the Rust server do the same. Nothing changes for a job that only one app has, or whose file the apps share.

**What to do:** if two of your apps have one job database and a job of the same name, let the queue run empty before you update. Nobody can tell which app sent a job that waits there from before, so no app takes it, and `fyrqo jobs failed` shows its dead letters as `/cleanup`. To give what is left to one of the apps, change the name in the database: `UPDATE fyrqo_jobs SET name = 'billing/cleanup' WHERE name = 'cleanup'`. The [guide](/docs/services#shared-jobs) says when a name changes later.
