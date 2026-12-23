---
"fyrqo": patch
---

A schedule runs once per due time on serverless hosts, also when each call of the host's scheduler reaches a new instance. A call makes up a run missed in the last hour only where all instances share the queue's locks: with `jobs.driver: 'database'`, or a `JobQueue` of your own.

Changes (Hosts): with the job drivers `memory`, and `cloudflare-queues` without `data.db`, a call of the host's scheduler starts only the schedules that are due in the minute it comes. A run whose call comes late is left out.

**What to do:** use the `database` driver when such a run must not be left out.

Changes (Hosts): on Cloudflare Workers, all schedules share one cron trigger in the generated Wrangler config, instead of one each. The next deploy replaces the old ones, there is nothing to change. Crons of your own start schedules only where the jobs' locks are in a shared database: the jobs' trigger fires in the same minute.
