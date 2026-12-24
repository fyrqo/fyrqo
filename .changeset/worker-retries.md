---
"fyrqo": patch
---

Retries and delayed jobs run on time on Cloudflare Workers when the jobs wait in a database.

Changes (Hosts): a Worker with `jobs.driver: 'database'` gets a cron trigger that fires every minute (`* * * * *`), also when no job has a schedule. An app whose own Wrangler config has such a trigger gets no second one. A retry or a delayed job waited until somebody sent the next job, or for the next schedule.
