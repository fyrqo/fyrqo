---
title: Jobs and schedules
description: Background jobs with typed payloads, retries with backoff and dead letters, and cron schedules that run once across instances, the same on both runtimes, on a server, Cloudflare Workers and serverless hosts.
section: Data & server
order: 11
---

# Jobs and schedules

A file in `src/jobs/` is a job: work that must happen, but not before the response. Its name is the file's name.

```ts title="src/jobs/send-receipt.ts"
import { job, s } from 'fyrqo/jobs'

export default job({
  payload: s.object({ orderId: s.string() }), // any schema source: s, Zod, Valibot, a JSON Schema
  retry: { attempts: 5, backoff: 'exponential', minDelay: '10s', maxDelay: '1h' },
  timeout: '30s',
  concurrency: 4,
  async run(ctx, { orderId }) {
    const [order] = await ctx.db.query('SELECT id, total FROM orders WHERE id = ?', [orderId])
    if (!order) return // cancelled in the meantime
    await ctx.kv.set(`receipt:${orderId}`, order)
  },
})
```

Any loader, action, endpoint, hook, channel or job sends one with `ctx.jobs`:

```ts title="src/routes/api/orders/+server.ts"
import { json, type RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const { lastInsertRowid } = await ctx.db.run('INSERT INTO orders (total) VALUES (?)', [29])
  const orderId = String(lastInsertRowid)
  await ctx.jobs.send('send-receipt', { orderId }) // typed by the job's name and payload
  await ctx.jobs.send('send-receipt', { orderId }, { delay: '5m', key: orderId })
  return json({ orderId })
}
```

- **Typed.** `fyrqo sync` (and `fyrqo dev`) writes the job names and payloads into `.fyrqo/types`, so a wrong name or payload is a type error. The payload's schema is also checked when it is sent: a payload that doesn't match rejects `send()` with `JobPayloadError`, and nothing is queued.
- **`delay`** is milliseconds or `'90s'`, `'15m'`, `'1h'`, `'2d'`. **`key`** deduplicates waiting or running jobs with the same job name and key. Repeating a send returns that job’s id. Different job names can reuse a key. Drain pending keyed jobs before upgrading a persistent queue to avoid duplicates across the change in key format.
- **Bounded.** A payload is JSON of at most `jobs.maxPayloadBytes` (64 KiB). The memory driver holds `jobs.maxQueued` jobs (10 000); past that `send()` throws.
- `run(ctx, payload)` gets `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.jobs`, `ctx.platform`, `ctx.job` (`id`, `name`, `attempt` from 1, `attempts`), the `requestId` of the request that sent it, and `ctx.signal`, aborted when the `timeout` passes or a [server that stops](#where-jobs-run) cuts the run off. What a job needs to know about a visitor (their address, their language) goes into its payload: it runs on its own, often in another process.

| Option | Default | What it does |
| --- | --- | --- |
| `payload` | none | The payload's schema ([schema sources](/docs/openapi)) |
| `retry.attempts` | 3 | Runs at most, the first included |
| `retry.backoff` | `'exponential'` | How the wait grows: `exponential` (doubles), `linear` (adds `minDelay`), `fixed` |
| `retry.minDelay` | `'10s'` | The wait before the first retry |
| `retry.maxDelay` | `'1h'` | The longest wait |
| `timeout` | `'60s'` | How long one run may take; a run past it fails (and is retried) |
| `concurrency` | 1 | Runs of this job at once, per process (per call of the consumer with [`cloudflare-queues`](#cloudflare-workers)) |
| `schedule` | none | A cron expression: the job runs on it ([Schedules](#schedules)) |
| `timezone` | UTC | The schedule's IANA time zone (`'Europe/London'`) |
| `overlap` | `false` | Whether the schedule starts another run while the last one waits or runs ([Schedules](#schedules)) |

## Retries and dead letters

Delivery is at least once: a run that throws, returns an error or passes its `timeout`, runs again after the backoff, until its attempts are spent. Make a job safe to run twice (check what it already did, or use `key`).

Each expired lease counts as an attempt, including when a worker stops abruptly. After the limit,
the next worker records a dead letter without invoking the job again.

A queue that fails for a moment costs no run: a job that has ended is noted again and again until that works, or until
its lease is over (its `timeout` and 30 seconds).

The queue has ten seconds for each answer. A database that fails over can lose a statement without a word, and a
statement without an answer counts as failed then: the runner says so in the log and asks again, and
`ctx.jobs.send()` throws `the queue did not answer in 10 s`. The job may be in the queue all the same. Sent with a
`key`, it is not queued twice when you send it again. While the queue answers nothing at all, the server is
[not ready](/docs/deployment#health-readiness-and-metrics). A server with `--jobs off` never asks, so it stays ready.

After the last attempt the job is a dead letter, and [`handleError`](/docs/error-handling#reporting-errors) is called with `where: 'job'` and `job` (`id`, `name`, `attempt`, `attempts`):

```ts title="src/hooks.ts"
import type { HandleError } from 'fyrqo/server'

export const handleError: HandleError = (failed) => {
  if (failed.where === 'job') console.error(`${failed.job.name} failed for good`, failed.error)
}
```

`ctx.jobs.failed(limit?)` lists the dead letters, newest first (100 by default; the memory driver keeps `jobs.maxFailed`, 1000), and `ctx.jobs.retry(id)` queues one again with its attempts counted from zero. `fyrqo jobs failed` and `fyrqo jobs retry <id>` do the same from the terminal.

**Renaming or removing a job.** Jobs that wait under a name the build does not have stay in the queue: while a deployment goes on, the old version still runs them, and so it does when you take the deployment back. The server's log says how many there are, at its start and once an hour. Seven days after its time such a job becomes a dead letter, which `handleError` hears of. To run them all, keep the old module until its jobs are done. On Cloudflare Queues such a job is a dead letter at once. Two projects with one database each take the other's jobs for renamed ones: give each project a database or a schema of its own.

## Drivers

Where queued jobs wait is `jobs.driver`, in `fyrqo.config.ts`:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  data: { db: { driver: 'sqlite', path: 'data/app.db' } },
  jobs: { driver: 'database' },
})
```

| Driver | Where jobs wait |
| --- | --- |
| `memory` (default) | In the process. Fine for development and tests; a queued job is lost on restart, and with several instances each runs its own |
| `database` | A table in [`ctx.db`](/docs/storage) (`fyrqo_jobs`, created on first use): every instance shares it, and each job is taken by one. Any `Database` works: SQLite, D1, or your own driver ([Your own driver](/docs/storage#your-own-driver)), on a database that knows `RETURNING`. Its `query` writes too: it takes the jobs |
| `cloudflare-queues` | The Worker's own queue ([Cloudflare](#cloudflare-workers)) |
| your own | `drivers.queue` in `src/hooks.ts`, see below |

Fyrqo ships the queue interface and these drivers; a driver for another product (a broker, a hosted queue) is the app's or that product's code.

**Your own queue** is any object with the methods of the `JobQueue` interface: `push`, `claim`, `complete`, `fail`, `release`, `failed`, `retry` and `lock` (`unlock`, `names` and `counts` are optional). Export it with your [other drivers](/docs/storage#your-own-driver), as the object or as a function of the environment that makes it. It takes the place of `jobs.driver`, on the TypeScript runtime:

<!-- TypeScript runtime only: a driver of the Rust server is written in Rust -->
```ts title="src/hooks.ts"
import { databaseQueue } from 'fyrqo/jobs'
import type { Drivers } from 'fyrqo/server'
import { postgres } from '@acme/fyrqo-postgres' // any package with a `Database`, or your own file

export const drivers = {
  // The built-in queue on a database of its own, apart from the app's.
  queue: ({ env }) => databaseQueue(postgres({ url: String(env.JOBS_DATABASE_URL) })),
} satisfies Drivers
```

When it fails for one job or schedule, the others still run. The log has each error once, until it changes.

## Schedules

A job with a `schedule` runs on it. It is a job like any other, with the same retries, logs and drivers:

```ts title="src/jobs/nightly-report.ts"
import { job } from 'fyrqo/jobs'

export default job({
  schedule: '0 2 * * *',
  timezone: 'Europe/London',
  async run(ctx) {
    await ctx.db.run('DELETE FROM sessions WHERE expires < ?', [Date.now()])
  },
})
```

- **Cron syntax:** five fields (minute, hour, day of month, month, day of week) with `*`, lists, ranges and steps (`*/15`, `1-5`, `MON-FRI`, `JAN`), or `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`. As in cron, a schedule that restricts both day fields runs when either matches. A schedule that can't be parsed is a warning, and the job is not scheduled.
- **Once across instances.** Each tick takes a lock in the queue's store, so three servers on the `database` driver run the nightly report once, not three times.
- **One app of several.** [Named apps](/docs/services#shared-jobs) with one `src/jobs` run its schedules in one of them.
- **One run at a time.** While a run waits, goes on or waits for its next attempt, the schedule's next one is left out, on all instances, and the log has a line with `"event":"skipped"` for it. So a job that is slower than its schedule does not pile up. With `overlap: true` each run is queued. `cloudflare-queues` queues each run too.
- **Time zones and clock changes.** A schedule in a time zone follows its local time. A job at a fixed time that a clock change skips (02:30 on the night the clock goes forward) runs right after the jump; one at a time that happens twice (when the clock goes back) runs once. Wildcard schedules (`*/15 * * * *`) run on real minutes. When a machine starts with a wrong clock and sets it right while the server runs, the next run comes by the new time.
- **Missed runs.** A run whose time comes while no server is there (a restart, an outage) is made up for when one starts: the latest one, once, with a line in the log. That needs a queue whose locks all instances share: the `database` driver, or a queue of your own (its `lock` has to hold for all instances). A schedule that is new or has changed has missed nothing, and `fyrqo dev` makes no run up. With `memory` such a run is left out, as nobody remembers it.
- **Missed runs on hosts with a scheduler of their own.** Each call of the host looks back one hour for a run that nobody made, if all instances share the queue's locks. With `memory`, and with `cloudflare-queues` without `data.db`, only the minute of the call counts, because a new instance can't tell a missed run from one that was made. A run whose call comes a minute late, or not at all, is then left out.
- **When the queue fails** in the middle of queuing a run, the runner gives its lock back and queues the run again at the next look. A queue of your own does that with `unlock(key, until)`, which ends the lock that `lock` gave until that time.

## Where jobs run

| Host | Jobs | Schedules |
| --- | --- | --- |
| A server (`fyrqo/adapters/bun`, `node`, `deno`, `rust`), and `fyrqo dev` | The server's runner: it polls the queue every `jobs.poll` ms (1000) and starts due jobs | The server's runner |
| Cloudflare Workers | The queue consumer Fyrqo generates (`cloudflare-queues`), or in the background of the request that sent them; retries and delayed jobs with a cron trigger | A cron trigger Fyrqo adds to the Worker's config |
| Vercel | In the background of the request that sent them | Vercel crons, written to the build |
| Netlify | In the background of the request that sent them | Scheduled functions, written to the build |
| AWS Lambda | In the request that sent them: the function ends when they are done ([AWS Lambda](/docs/deployment#aws-lambda)) | Deploy the generated EventBridge Scheduler template |
| Static | Not run (the build says which jobs) | Not run |

**Splitting HTTP from jobs.** The built server takes `--jobs` (or `FYRQO_JOBS`, or `server.jobs` in the config):

```bash
export NODE_ENV=production
bun dist/index.js --jobs off     # HTTP only: jobs it sends wait in the queue
bun dist/index.js --jobs only    # the jobs and schedules, no HTTP
```

With the `database` driver, run as many of each as you need. Do this when a job works for long without a pause (images, many rows): on the TypeScript runtime it shares its thread with the requests of that process, and they wait. `--jobs off` on the `memory` driver is a warning: what that server queues stays in its memory.

**Shutdown.** On a stop signal the runner takes no new jobs; running ones get the shutdown timeout (`server.shutdown.timeout`) less a second to finish. Those that are still running then go back to the queue for another instance, before `onStop` runs. Their `ctx.signal` is aborted, and how they end on this server no longer counts.

On native Rust builds that unwind on panic, a panic in a job handler counts as a failed attempt.
Retries and dead letters follow the job's usual policy. Other jobs and schedules keep running.
The queue records a generic error and leaves the panic details out of the dead letter.

### Cloudflare Workers

Schedules become one [cron trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) in the generated Wrangler config, next to your own. It has the minutes and hours of all schedules, and each time the jobs run that are due. For a schedule in a time zone it fires every hour, and the job runs when its local time comes. Your own `scheduled` handler in `src/worker.ts` keeps its crons; the one Fyrqo added never reaches it.

With `jobs.driver: 'database'`, or a queue of your own, the trigger fires every minute, also when no job has a schedule: a retry and a delayed job wait in the queue until somebody looks. When your own config has a trigger for every minute, that one does it, and Fyrqo adds none.

With `jobs.driver: 'cloudflare-queues'`, jobs go to a [queue](https://developers.cloudflare.com/queues/): the build adds its producer (binding `FYRQO_JOBS_QUEUE`, or `jobs.binding`) and consumer (queue `<worker name>-jobs`, or `jobs.queue`), and the Worker's `queue` handler runs the jobs. Cloudflare holds the retries and their delays. It holds a message for 12 hours at most: a job with a longer delay comes back then, and is sent again with the rest of it. Dead letters are kept in `ctx.db` when `data.db` is set (D1), else in the isolate's memory. A `key` is remembered in `ctx.kv` while its job waits. Create the queue once with `wrangler queues create <name>`. Another queue's batches still go to your own `queue` handler.

`concurrency` holds for each call of the consumer, which brings up to 10 jobs. When many jobs wait, Cloudflare makes several calls at once. For a job that must run alone, write the consumer in your own Wrangler config (`queues.consumers`), with the queue's name, `max_concurrency: 1` and `max_retries: 100`, as in the one that Fyrqo writes: Fyrqo counts the attempts itself, and Cloudflare drops a message that has no retries left. Fyrqo keeps a consumer that is there. A call ends after 15 minutes, so the jobs it has no time for go back to the queue, without a count of their attempts.

Pages Functions run only `fetch`: there, jobs run after the request that sent them, and schedules don't tick. The Workers target (the default) runs both.

### Serverless hosts

Use a shared durable queue on serverless hosts. A `database` queue preserves delayed jobs and
retries between invocations. It still needs a scheduler to wake the runner. Execution can be
late by the polling interval plus the host’s own delay.

- Vercel and Netlify builds with jobs schedule a one-minute poll even without a user cron.
  Choose a plan supporting that frequency. Vercel calls `GET /_fyrqo/jobs/cron` with the
  configured `CRON_SECRET`. The endpoint requires `Authorization: Bearer <secret>` and
  remains disabled without that variable. An external scheduler can use the same endpoint.
- Lambda builds with jobs write `dist/lambda/jobs-schedule.json`. Deploy this CloudFormation
  template with `FunctionArn` and `SchedulerRoleArn`. Use a role that EventBridge Scheduler
  can assume to invoke only the target function. Its one-minute schedule invokes Lambda directly.
  The HTTP handler keeps its normal route and authentication checks.

## The Rust runtime

Jobs compile to Rust with the rest of the app (`--runtime rust`): `run` becomes an async Rust function, and `ctx.jobs` works in compiled routes. The native server runs them as the TS one does (`--jobs`, `FYRQO_JOBS`, the shutdown), with the `memory` and `database` drivers; the Rust Worker gets the same cron trigger and queue consumer. Cron parsing, the time zones, the backoff and the `database` driver's SQL are the same on both runtimes, checked by shared tests. A `JobQueue` object is a TS-runtime driver.

## Visibility

- `fyrqo dev` logs each job as it is queued, run, retried or failed. A built server writes one JSON line per run that ends (`{"job": {"event", "name", "id", "attempt", "ms", "requestId"}}`, with `error` when it failed; `event` is `done`, `retry` or `failed`).
- `fyrqo jobs` lists the jobs of the last build, their options and the next run of each schedule. `fyrqo jobs failed`, `retry <id>` and `send <name> [json]` reach a `database` queue from the terminal ([CLI](/docs/cli)).

### Metrics

With [`metrics()`](/docs/deployment#health-readiness-and-metrics) on, a server's metrics have its jobs, the same from
both runtimes:

| Metric | What it says |
| --- | --- |
| `fyrqo_jobs_waiting` | Jobs whose time has come and that have not ended. One that runs is still among them, a delayed one is not |
| `fyrqo_jobs_dead` | Dead letters in the queue |
| `fyrqo_job_runs_total{job,result}` | Runs that ended: `done`, `retry` (failed, and it runs again) or `failed` (a dead letter now). It starts at 0 for every job |
| `fyrqo_job_duration_seconds{job}` | How long the runs took, as a histogram from 10 ms to 30 minutes |
| `fyrqo_job_last_success_timestamp_seconds{job}` | When a run last succeeded, in Unix time |

A nightly report that did not run is then an alert:

```yaml
# Prometheus: no success for 26 hours. `max` over the instances, as each knows of its own runs.
- alert: NightlyReportMissing
  expr: time() - max(fyrqo_job_last_success_timestamp_seconds{job="nightly-report"}) > 26 * 3600
```

- **Each process counts the runs it made**, since its start. TypeScript workers of one machine are added up. After a
  restart there is no last success until the next one, so keep the alert's `for` longer than a deployment takes.
- **The queue is counted when a scrape asks**, one count at a time. The `database` driver counts from its index and
  reads no job. Instances that share a queue each say the same two numbers: take the `max`, not the `sum`. With
  `memory` each process has a queue of its own.
- **When the queue does not answer** in 2 seconds, the two numbers are left out of that scrape, and the rest is there.
  A queue of your own has them with the optional method `counts(now)`: `name`, `waiting` and `dead` for each job.
- **`--jobs only` has no HTTP**, so nobody can scrape it. Its numbers go out with
  [telemetry](/docs/deployment#tracing-opentelemetry), as `fyrqo.jobs.waiting`, `fyrqo.jobs.dead`, `fyrqo.job.runs`,
  `fyrqo.job.duration` and `fyrqo.job.last_success`. The two gauges are also at the servers that take the requests, with
  `--jobs off` too.
- `job` is a name of the build, and `""` for a job under a name that it does not have. A run that a stop has cut off is
  not counted: the job goes back to the queue.
- Hosts that run jobs without a server of Fyrqo's (Workers, Vercel, Netlify, Lambda) have no metrics.

## Testing

In a test nothing runs a job by itself: `ctx.jobs.sent()` (or `app.jobs.sent()` of `loadApp`) lists what was sent,
and `runJobs()` runs what is due at the time `clock` says, schedules and retries included, on both runtimes
([Testing](/docs/testing#jobs)):

```ts title="src/routes/api/orders/+server.test.ts"
import { expect, test } from 'bun:test'
import { createContext, runJobs } from 'fyrqo/test'
import sendReceipt from '../../../jobs/send-receipt.ts'
import { POST } from './+server.ts'

test('an order sends its receipt now, and a reminder in five minutes', async () => {
  const ctx = createContext({ method: 'POST', jobs: { 'send-receipt': sendReceipt } })
  await ctx.db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER)')
  await POST(ctx)
  expect((await ctx.jobs.sent()).map((j) => j.name)).toEqual(['send-receipt', 'send-receipt'])
  // The first one runs, with ctx.db and ctx.kv. The delayed one waits for the clock.
  expect(await runJobs(ctx)).toMatchObject([{ name: 'send-receipt', outcome: 'done' }])
  expect(await ctx.kv.get('receipt:1')).toEqual({ id: 1, total: 29 })
})
```

A job's `run` is a function: call it with a context and a payload to test it.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `jobs.dir` | `'jobs'` | The folder of the jobs, in `srcDir` |
| `jobs.driver` | `'memory'` | Where queued jobs wait ([Drivers](#drivers)) |
| `jobs.poll` | 1000 | Milliseconds between two looks at the `database` queue |
| `jobs.maxQueued` | 10 000 | Jobs the `memory` driver holds |
| `jobs.maxFailed` | 1000 | Dead letters the `memory` driver keeps |
| `jobs.maxPayloadBytes` | 65 536 | The largest payload, as JSON |
| `jobs.binding` | `'FYRQO_JOBS_QUEUE'` | `cloudflare-queues`: the producer binding |
| `jobs.queue` | `'<worker name>-jobs'` | `cloudflare-queues`: the queue's name |
| `server.jobs` | `'on'` | Where the built server runs jobs: `on`, `off` or `only` |

See also: [Storage](/docs/storage) for `ctx.db` and `ctx.kv`, [Error handling](/docs/error-handling) for `handleError`, [Deployment](/docs/deployment).
