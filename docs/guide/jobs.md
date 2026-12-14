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
    const [order] = await ctx.db.query('SELECT * FROM orders WHERE id = ?', [orderId])
    await ctx.kv.set(`receipt:${orderId}`, order)
  },
})
```

Any loader, action, endpoint, hook, channel or job sends one with `ctx.jobs`:

```ts title="src/routes/api/orders/+server.ts"
import { json } from 'fyrqo/server'

export async function POST(ctx) {
  const orderId = crypto.randomUUID()
  await ctx.jobs.send('send-receipt', { orderId }) // typed by the job's name and payload
  await ctx.jobs.send('send-receipt', { orderId }, { delay: '5m', key: orderId })
  return json({ orderId })
}
```

- **Typed.** `fyrqo sync` (and `fyrqo dev`) writes the job names and payloads into `.fyrqo/types`, so a wrong name or payload is a type error. The payload's schema is also checked when it is sent: a payload that doesn't match rejects `send()` with `JobPayloadError`, and nothing is queued.
- **`delay`** is milliseconds or `'90s'`, `'15m'`, `'1h'`, `'2d'`. **`key`** keeps one waiting or running job per key: sending again while one is gives back its id.
- **Bounded.** A payload is JSON of at most `jobs.maxPayloadBytes` (64 KiB). The memory driver holds `jobs.maxQueued` jobs (10 000); past that `send()` throws.
- `run(ctx, payload)` gets `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.jobs`, `ctx.platform`, `ctx.job` (`id`, `name`, `attempt` from 1, `attempts`), the `requestId` of the request that sent it, and `ctx.signal`, aborted when the `timeout` passes.

| Option | Default | What it does |
| --- | --- | --- |
| `payload` | none | The payload's schema ([schema sources](/docs/openapi)) |
| `retry.attempts` | 3 | Runs at most, the first included |
| `retry.backoff` | `'exponential'` | How the wait grows: `exponential` (doubles), `linear` (adds `minDelay`), `fixed` |
| `retry.minDelay` | `'10s'` | The wait before the first retry |
| `retry.maxDelay` | `'1h'` | The longest wait |
| `timeout` | `'60s'` | How long one run may take; a run past it fails (and is retried) |
| `concurrency` | 1 | Runs of this job at once, per process |
| `schedule` | none | A cron expression: the job runs on it ([Schedules](#schedules)) |
| `timezone` | UTC | The schedule's IANA time zone (`'Europe/London'`) |

## Retries and dead letters

Delivery is at least once: a run that throws, or passes its `timeout`, runs again after the backoff, until its attempts are spent. Make a job safe to run twice (check what it already did, or use `key`).

After the last attempt the job is a dead letter, and [`handleError`](/docs/error-handling#reporting-errors) is called with `where: 'job'` and `job` (`id`, `name`, `attempt`, `attempts`):

```ts title="src/hooks.ts"
export function handleError({ error, where, job }) {
  if (where === 'job') report(error, { job: job.name, id: job.id })
}
```

`ctx.jobs.failed(limit?)` lists the dead letters, newest first (100 by default; the memory driver keeps `jobs.maxFailed`, 1000), and `ctx.jobs.retry(id)` queues one again with its attempts counted from zero. `fyrqo jobs failed` and `fyrqo jobs retry <id>` do the same from the terminal.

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
| `database` | A table in [`ctx.db`](/docs/storage) (`fyrqo_jobs`, created on first use): every instance shares it, and each job is taken by one. Any `Database` works: SQLite, D1, or your own driver ([Your own driver](/docs/storage#your-own-driver)) |
| `cloudflare-queues` | The Worker's own queue ([Cloudflare](#cloudflare-workers)) |
| a `JobQueue` object | Your own queue: any object with the methods of the `JobQueue` interface (`push`, `claim`, `complete`, `fail`, `release`, `failed`, `retry`, `lock`). `memoryQueue()` and `databaseQueue(db)` are the built-in ones |

Fyrqo ships the queue interface and these drivers; a driver for another product (a broker, a hosted queue) is the app's or that product's code.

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
- **Time zones and clock changes.** A schedule in a time zone follows its local time. A job at a fixed time that a clock change skips (02:30 on the night the clock goes forward) runs right after the jump; one at a time that happens twice (when the clock goes back) runs once. Wildcard schedules (`*/15 * * * *`) run on real minutes.
- **Missed ticks.** A runner that falls behind (a busy process) makes up a missed tick once, not once per missed minute. Ticks while no server runs are not made up.

## Where jobs run

| Host | Jobs | Schedules |
| --- | --- | --- |
| A server (`fyrqo/adapters/bun`, `node`, `deno`, `rust`), and `fyrqo dev` | The server's runner: it polls the queue every `jobs.poll` ms (1000) and starts due jobs | The server's runner |
| Cloudflare Workers | The queue consumer Fyrqo generates (`cloudflare-queues`), or in the background of the request that sent them | Cron triggers Fyrqo adds to the Worker's config |
| Vercel | In the background of the request that sent them | Vercel crons, written to the build |
| Netlify | In the background of the request that sent them | Scheduled functions, written to the build |
| AWS Lambda | In the background of the request that sent them | An EventBridge rule you add, calling the cron path |
| Static | Not run (the build says which jobs) | Not run |

**Splitting HTTP from jobs.** The built server takes `--jobs` (or `FYRQO_JOBS`, or `server.jobs` in the config):

```bash
bun dist/index.js --jobs off     # HTTP only: jobs it sends wait in the queue
bun dist/index.js --jobs only    # the jobs and schedules, no HTTP
```

With the `database` driver, run as many of each as you need. `--jobs off` on the `memory` driver is a warning: what that server queues stays in its memory.

**Shutdown.** On a stop signal the runner takes no new jobs; running ones get the shutdown timeout (`server.shutdown.timeout`) to finish, then go back to the queue for another instance.

### Cloudflare Workers

Schedules become [cron triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) in the generated Wrangler config, next to your own. A schedule in a time zone becomes an hourly trigger at its minutes, and the job runs when its local time comes. Your own `scheduled` handler in `src/worker.ts` keeps its crons; the ones Fyrqo added never reach it.

With `jobs.driver: 'cloudflare-queues'`, jobs go to a [queue](https://developers.cloudflare.com/queues/): the build adds its producer (binding `FYRQO_JOBS_QUEUE`, or `jobs.binding`) and consumer (queue `<worker name>-jobs`, or `jobs.queue`), and the Worker's `queue` handler runs the jobs. Cloudflare holds the retries and their delays (at most 12 hours); dead letters are kept in `ctx.db` when `data.db` is set (D1), else in the isolate's memory. A `key` is remembered in `ctx.kv` while its job waits. Create the queue once with `wrangler queues create <name>`. Another queue's batches still go to your own `queue` handler.

Pages Functions run only `fetch`: there, jobs run after the request that sent them, and schedules don't tick. The Workers target (the default) runs both.

### Serverless hosts

Vercel's crons and an EventBridge rule call `GET /_fyrqo/jobs/cron`, which ticks the schedules and runs what is due. It answers only with `CRON_SECRET` set in the environment and sent as `Authorization: Bearer <secret>` (Vercel sends it); without the variable the path does not exist. Any outside scheduler can call it the same way.

On a serverless host the `memory` driver keeps a job in one instance's memory, so a retry or a delayed job is lost when the instance stops: the build says so. Use `database`.

## The Rust runtime

Jobs compile to Rust with the rest of the app (`--runtime rust`): `run` becomes an async Rust function, and `ctx.jobs` works in compiled routes. The native server runs them as the TS one does (`--jobs`, `FYRQO_JOBS`, the shutdown), with the `memory` and `database` drivers; the Rust Worker gets the same cron triggers and queue consumer. Cron parsing, the time zones, the backoff and the `database` driver's SQL are the same on both runtimes, checked by shared tests. A `JobQueue` object is a TS-runtime driver.

## Visibility

- `fyrqo dev` logs each job as it is queued, run, retried or failed. A built server writes one JSON line per run that ends (`{"job": {"event", "name", "id", "attempt", "ms", "requestId"}}`, with `error` when it failed; `event` is `done`, `retry` or `failed`).
- `fyrqo jobs` lists the jobs of the last build, their options and the next run of each schedule. `fyrqo jobs failed`, `retry <id>` and `send <name> [json]` reach a `database` queue from the terminal ([CLI](/docs/cli)).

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
  await POST(ctx)
  expect((await ctx.jobs.sent()).map((j) => j.name)).toEqual(['send-receipt', 'send-receipt'])
  await runJobs(ctx) // runs the first one, with ctx.db and ctx.kv; the delayed one waits for the clock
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
