/**
 * How the queue and the runner of background jobs work: values that no option sets. What an app sets for its jobs is in
 * `defaults.ts`. Imported directly (`#config/defaults-jobs`), not re-exported.
 */

/** How far back (minutes) a call of the host's scheduler looks for a missed run, where all instances share the locks. */
export const JOBS_CRON_CATCHUP = 60
/** Milliseconds a claimed job is held past its `timeout`: a worker that died lets it go after that. */
export const JOBS_LEASE_MARGIN = 30_000
/**
 * Milliseconds the queue has to answer a question. Less than the lease's margin: a claimed job must start while its
 * lease still covers its `timeout`.
 */
export const JOBS_QUEUE_TIMEOUT = 10_000
/** Milliseconds the runner waits for one answer of the queue before it asks the next question beside it. */
export const JOBS_QUEUE_PATIENCE = 100
/**
 * Milliseconds before the queue is asked again to note what a run did, when it failed: four times as long each time,
 * while the job is held.
 */
export const JOBS_NOTE_PAUSE = 100
/** Milliseconds between two looks for queued jobs that the build does not have (renamed or removed since). */
export const JOBS_UNKNOWN_EVERY = 3_600_000
/**
 * Milliseconds after its time that a job of an unknown name becomes a dead letter (a week): long enough for a
 * deployment that is taken back, and nobody has to find the row by hand.
 */
export const JOBS_UNKNOWN_KEPT = 604_800_000
/** The `key` of a schedule's run: one waits or runs at a time, unless the job says `overlap`. */
export const JOBS_SCHEDULE_KEY = '@schedule'
/** The `database` driver's tables: the jobs (queued, running and dead letters) and the schedule locks. */
export const JOBS_TABLE = 'fyrqo_jobs'
export const JOBS_LOCK_TABLE = 'fyrqo_job_locks'
/**
 * Milliseconds a schedule's lock on one tick is kept after the next tick: until then it says that this one was run, to
 * a slow instance and to a server that starts.
 */
export const JOBS_LOCK_TTL = 86_400_000
/** Milliseconds the queue remembers that it has seen a schedule (ten years): only one it knows can have missed a run. */
export const JOBS_SCHEDULE_TTL = 315_360_000_000
/** `ctx.kv` keys that remember a `key`'s job on Cloudflare Queues (it has no lookup of its own). */
export const JOBS_KEY_PREFIX = 'fyrqo:job-key:'
/** Years of a time zone's offsets the build writes for the Rust runtime (it has no time zone database). */
export const JOBS_ZONE_YEARS = 30
/** Upper bounds, in seconds, of the buckets of `fyrqo_job_duration_seconds`. A job takes longer than a request. */
export const JOBS_METRICS_BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 1800] as const
/** Milliseconds a scrape waits for the queue to count its jobs. After that it goes without the two numbers. */
export const JOBS_COUNT_TIMEOUT = 2000
/** The path serverless hosts' crons (Vercel) call to run a schedule; the request must carry `CRON_SECRET`. */
export const JOBS_CRON_PATH = '/_fyrqo/jobs/cron'
/** The variable holding the secret a host's cron call carries as a bearer token (Vercel sets it). */
export const JOBS_CRON_SECRET_ENV = 'CRON_SECRET'
