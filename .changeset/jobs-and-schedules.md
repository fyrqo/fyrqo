---
'fyrqo': minor
---

Background jobs and schedules (RFC 0023). A file in `src/jobs/` default-exports `job({ payload, retry, timeout,
concurrency, schedule, timezone, run })` from the new `fyrqo/jobs`; `ctx.jobs.send(name, payload, { delay, key })`
queues a run, typed by the job's name and checked by its schema. Failing runs are retried with backoff, the last
failure becomes a dead letter (`ctx.jobs.failed()`, `ctx.jobs.retry(id)`) and reaches `handleError` with
`where: 'job'`. Queues are an interface (`JobQueue`): built in are `memory`, `database` (a table in `ctx.db`, shared by
every instance) and `cloudflare-queues` (the Worker's own queue). Cron schedules in any time zone run once across
instances. A built server runs them (`--jobs on|off|only`, `FYRQO_JOBS`, `server.jobs`), Cloudflare Workers get cron
triggers and a queue consumer, Vercel crons and Netlify scheduled functions are written, and `fyrqo jobs` lists the
jobs, their next runs and the dead letters. Both runtimes. See [Jobs and schedules](https://www.fyrqo.com/docs/jobs).

`HandleError`'s input is a union now: with `where: 'job'`, `ctx` is the job's context (no `url`) and `job` names the
run. A `handleError` that reads `ctx.url` checks `where` first.
