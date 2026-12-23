# RFC 0023: Pluggable data drivers, jobs and schedules

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-18; accepted when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Two things an app's server needs on every host, with nothing fixed by the framework:
1. **Data drivers are pluggable.** `ctx.kv`, `ctx.db` and `ctx.files` take any driver that implements their
   public interface, not only the built-in list. That covers the app's own driver, a package, or a database such as
   Postgres, Redis or another database.
2. **Jobs and schedules work everywhere.** Background jobs with typed payloads and retries, and scheduled tasks,
   on every host and both runtimes. Today queues and crons exist on Cloudflare only (`src/worker.ts`).

## Motivation

- **Drivers are a fixed list.** `createData` (`packages/fyrqo/src/data/index.ts`) accepts `memory`, `sqlite` and
  `cloudflare-kv` for `kv`, `sqlite` and `d1` for `db`, and `r2` and `fs` for `files`. Anything else throws
  `unknown driver`. An app on Postgres, S3 or Redis can't use `ctx.db`, `ctx.files` or `ctx.kv` at all. That is a
  hardcoded choice (RFC 0020), and it would block the maintainer's own database later.
- **Sessions, rate limits, the response cache, idempotency keys and server stores** (RFCs 0016, 0018, 0019) all
  store things. They should share one driver model, not invent one each.
- **Jobs.** Sending an email after an order, resizing an upload, a nightly report: every real app has them.
  `background()` (RFC 0019) covers work that may be lost if the process dies. Jobs are for work that must happen.

## Detailed design

### 1. Drivers

```ts
// fyrqo.config.ts
import { postgres } from '@acme/fyrqo-postgres' // any package, or the app's own file
import { s3 } from 'my-s3-driver' // the app's own, or a package's

data: {
  kv: { driver: 'cloudflare-kv', binding: 'KV' },      // built-in, by name (as today)
  db: { driver: postgres({ url: env.DATABASE_URL }) }, // any object implementing Database
  files: { driver: s3({ bucket: 'uploads', endpoint: env.S3_ENDPOINT }) },
  // several of each, by name: ctx.dbs.analytics, ctx.kvs.cache
  dbs: { analytics: { driver: 'sqlite', path: 'analytics.db' } },
}
```

- **The interfaces are public and stable:** `KvStore`, `Database` and `FileStore`. They exist today inside the
  `data` area, and become documented exports of `fyrqo/server`. A conformance test suite is exported with them
  (`fyrqo/test/drivers`), so a driver author can prove a driver behaves as the built-in ones do.
- **`Database` grows what real drivers need,** each optional and feature-checked:
  - `transaction(fn)`;
  - `batch(statements)`;
  - prepared statements;
  - a `dialect` name, so an ORM or query builder on top can adapt.

  `ctx.db` stays a thin SQL interface. Apps that use an ORM give the ORM its own connection, or wrap `ctx.db`.
- **Built-in additions:**
- **Typed.** `ctx.db` has the type of the driver configured, through declaration merging written by `fyrqo sync`.
  A driver's extra methods are available without casts.
- **One model for everything that stores.** Sessions, rate limits, the response cache, idempotency keys, jobs and
  server-store `persist` each take a `store`. It can be a `KvStore` or `Database` named in `data` (`store: 'kv'`,
  `store: 'kvs.cache'`), or a driver object.
- **Rust runtime.**
  - The built-in drivers exist in Rust.
  - A custom driver for the Rust runtime is a Rust crate implementing the same traits (`fyrqo::data::KvStore`…),
    named in the config (`driver: { rust: 'acme_postgres::driver' }`).
  - A TS-only driver on a `runtime: 'rust'` build is a build error that says so.

### 2. Jobs

```ts
// src/jobs/send-receipt.ts (the folder is `jobs.dir`, any name)
import { job, s } from 'fyrqo/jobs'

export default job({
  payload: s.object({ orderId: s.string().uuid() }), // any schema source (RFC 0021)
  retry: { attempts: 5, backoff: 'exponential', minDelay: '10s', maxDelay: '1h' },
  timeout: '30s',
  concurrency: 4,
  async run(ctx, { orderId }) { await sendReceipt(ctx, orderId) },
})

// anywhere on the server
await ctx.jobs.send('send-receipt', { orderId })                 // typed by job name
await ctx.jobs.send('send-receipt', { orderId }, { delay: '5m', key: orderId }) // delayed; `key` deduplicates
```

- **Delivery:** at least once. A job that throws is retried with backoff. After the last attempt it goes to a
  dead-letter list (`ctx.jobs.failed()`, `retry(id)`), and `handleError` (RFC 0018) is called.
- **Drivers** (`jobs.driver`):
  - memory (development and tests; lost on restart, and it says so);
  - SQLite or any `Database` (a jobs table, safe for several workers);
  - Cloudflare Queues;
  - the app's own.
- **Where jobs run:**
  - by default, in the server process;
  - `--jobs only` (or `FYRQO_JOBS=only`) starts the built server as a worker with no HTTP, and `--jobs off` as
    HTTP only, so they scale separately. It's chosen at start, like `--mode`;
  - on Cloudflare, the queue consumer is generated.
- **Shutdown:** running jobs finish, or are released back to the queue after the grace period.
- **Bounded (RFC 0017):** concurrency, payload size and the queue length in the memory driver.

### 3. Schedules

```ts
// src/jobs/nightly-report.ts
export default job({ schedule: '0 2 * * *', timezone: 'Europe/London', run: async (ctx) => { … } })
```

- A scheduled job is a job, with the same retries, logs and drivers.
- **One run per tick across instances:** the driver takes a lock (the `Database` or KV), so three servers don't
  run the report three times.
- **On hosts with their own schedulers** (Cloudflare cron triggers, Vercel and Netlify crons) the build writes
  the host's config, and the host calls the job. On a server, Fyrqo's scheduler runs it.
- **On the static adapter,** jobs and schedules are a build error, naming the job.

### 4. Visibility

- `fyrqo jobs` lists jobs, schedules and their next run. In development, `fyrqo dev` logs each job as it's queued,
  run, retried or failed.
- Each run is a span and a log line with the request id that sent it (RFC 0018).

## Cost

- No client cost: jobs and drivers are server-only (RFC 0015).
- Server: nothing until `src/jobs` has a file or a driver is configured.

## Alternatives

- **Leave drivers fixed and tell apps to use their own clients:** then sessions, rate limits and caches can't
  share the app's storage, and `ctx.db` is useless outside SQLite and D1.
- **Leave jobs to external services:** every app then wires its own queue, differently per host. The typed
  payload and the retry rules are worth having once.

## Adoption

Additive. Driver names keep working. `src/worker.ts` handlers on Cloudflare keep working, and a `queue` handler
there and Fyrqo's jobs can coexist on different queues.

## Implementation plan

1. Custom drivers accepted in `data`, named extra stores, the exported conformance suite, typed `ctx.db`.
2. `transaction`, `batch` and `dialect` on `Database`.
3. Rust traits and the config form for Rust drivers.
4. Jobs: memory and `Database` drivers, retries, the dead-letter list, `--jobs only`.
5. Schedules with the cross-instance lock, and host cron config.
6. The Cloudflare Queues driver for jobs (the host's own queue), and `fyrqo jobs`.

Step 1 lands in 0.9, because RFCs 0016, 0018 and 0019 build on the store model. Jobs land in 0.12.

## Decided

- **Fyrqo ships driver interfaces, not drivers for other products** (maintainer, 2026-12-14). The S3 and
  Redis/Valkey drivers, and Redis for jobs, sessions and rate limits, are out: storage products are their own
  projects' work. Fyrqo keeps the interfaces (`KvStore`, `Database`, `FileStore`, `SessionStore`,
  the job queue, and their Rust traits), the conformance suite a driver proves itself with, the built-in memory and
  SQLite drivers, and the host's own bindings (Cloudflare KV, D1, R2, Queues).

- **Where a driver object lives** (steps 1 and 2, 2026-12-15). The options of `fyrqo.config.ts` reach the built
  server as JSON (`options.json`, the Rust server's `app.json`), where an object loses its methods, and a driver
  written there would also run at build time with the build's secrets. So a driver of the app's is exported as
  `drivers` from `src/hooks.ts`, which the build already bundles into every server (`fyrqo dev`, each JS adapter,
  the Cloudflare Worker and its `platformContext()`), next to `audit` and `init`. A value there is an object or a
  function of `{ env }`, made once on first use, when a Worker's bindings are known. `fyrqo sync` types `ctx.db`
  from it. A driver object in `data` is refused when the config is read, with where it goes. The first example above
  is written `export const drivers = { db: ({ env }) => postgres({ url: env.DATABASE_URL }) } satisfies Drivers`.
  On the Rust runtime a driver is a Rust type given to `App::builder()` (`.db`, `.named_kv`, `.named_db`); naming
  one in the config for the compiled server is step 3.

## Unresolved questions

None.
