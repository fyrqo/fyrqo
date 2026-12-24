---
'fyrqo': minor
---

Changes (Servers): `export const ready` in `src/hooks.ts` is asked by the readiness check, on the TypeScript and the
Rust server. While it throws, or takes longer than `server.health.timeout` (3 seconds), `/_fyrqo/ready` answers 503 and
no traffic comes. The reason is in the log. Without `ready` nothing changes.

Changes (Servers): the metrics have the background jobs: how many wait, the dead letters, each run by job and result,
how long runs take and when a job last succeeded. The telemetry sends them too.
**What to do:** a `JobQueue` of your own can add the optional method `counts(now)`, for the two numbers of the queue.
