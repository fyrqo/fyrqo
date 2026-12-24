/**
 * The background jobs in `server.metrics` and `server.telemetry` (RFC 0045): how many wait, how many are dead letters,
 * and each run by its job and result. The labels are the names of the build's jobs, so memory stays flat.
 * `fyrqo-server` writes the same text.
 */
import { JOBS_COUNT_TIMEOUT, JOBS_METRICS_BUCKETS } from '#config/defaults-jobs'
import { Check } from './check.ts'
import { type Counts, GAUGE, LATEST } from './counts.ts'
import type { JobResult, Starts } from './types.ts'

type AppJobs = NonNullable<Starts['jobs']>

/** Runs and their durations by job, and how long the queue is, as the exporter sends them. */
export interface JobsSnapshot {
  buckets: readonly number[]
  runs: { job: string; result: JobResult; n: number }[]
  durations: { job: string; cumulative: number[]; sum: number; total: number }[]
  succeeded: { job: string; at: number }[]
  /** Left out while the queue does not say. */
  waiting?: number
  dead?: number
}

const RESULTS = ['done', 'failed', 'retry'] as const satisfies readonly JobResult[]
const RUNS = 'job runs '
const SECONDS = 'job seconds '
const BUCKET = 'job bucket '
const SUCCEEDED = `${LATEST}job success `
const WAITING = `${GAUGE}jobs waiting`
const DEAD = `${GAUGE}jobs dead`

const byName = ([a]: [string, unknown], [b]: [string, unknown]): number =>
  a < b ? -1 : a > b ? 1 : 0

/** What `counts` has under names that begin with `start`, by the rest of the name. */
const under = (counts: Counts, start: string): [string, number][] =>
  Object.entries(counts)
    .filter(([name]) => name.startsWith(start))
    .map(([name, n]): [string, number] => [name.slice(start.length), n])
    .sort(byName)

/** What a server counts of its jobs. */
export class JobMetrics {
  readonly #jobs: AppJobs
  readonly #counts: Counts = {}
  readonly #length: Check<{ waiting: number; dead: number } | undefined>
  /** The app has started, so its queue may be asked. */
  #started = false

  constructor(jobs: AppJobs, log: (what: string, error: unknown) => void) {
    this.#jobs = jobs
    // From zero, so that the first failure of a job is an increase.
    for (const name of jobs.names ?? []) this.#begin(name)
    this.#length = new Check(
      async () => jobs.counts?.(),
      JOBS_COUNT_TIMEOUT,
      // The queue's own limit on an answer is shorter: a question that is lost ends with it.
      Number.POSITIVE_INFINITY,
      (failed) => {
        if (failed) log('the queue did not count its jobs', failed.error)
      },
    )
  }

  /** Every result of `job` has a count, `0` at first. */
  #begin(job: string): void {
    for (const result of RESULTS) this.#counts[`${RUNS}${result} ${job}`] ??= 0
  }

  /** A run of `name` has ended with `result` after `ms`. A name that the build does not have is ''. */
  ran(name: string, result: JobResult, ms: number): void {
    const counts = this.#counts
    const job = this.#jobs.names?.includes(name) ? name : ''
    if (job === '') this.#begin(job)
    const more = (key: string, n: number): void => {
      counts[key] = (counts[key] ?? 0) + n
    }
    const seconds = ms / 1000
    more(`${RUNS}${result} ${job}`, 1)
    more(`${SECONDS}${job}`, seconds)
    for (const [i, le] of JOBS_METRICS_BUCKETS.entries())
      more(`${BUCKET}${i} ${job}`, seconds <= le ? 1 : 0)
    if (result === 'done') counts[`${SUCCEEDED}${job}`] = Date.now() / 1000
  }

  start(): void {
    this.#started = true
  }

  /** The app's database may be closed from now on. */
  end(): void {
    this.#length.end()
  }

  /** The runs that this worker has counted. */
  runs(): Counts {
    return this.#counts
  }

  /**
   * How long the queue is. A queue in memory is each worker's own, and a part of the sum of all workers. One that they
   * share (`shared`) is no part of it: who is asked counts it, for that answer alone.
   */
  async length(shared: boolean): Promise<Counts> {
    if (!this.#started || (this.#jobs.shared?.() ?? false) !== shared) return {}
    const length = (await this.#length.answer())?.value
    return length ? { [WAITING]: length.waiting, [DEAD]: length.dead } : {}
  }

  /** The runs and `length` as they are now, for the OTLP exporter. */
  async snapshot(): Promise<JobsSnapshot> {
    const length = { ...(await this.length(false)), ...(await this.length(true)) }
    return snapshotOf({ ...this.#counts, ...length })
  }
}

/** The counts of the jobs in `all`, by job. */
function snapshotOf(all: Counts): JobsSnapshot {
  const of = (name: string): number => all[name] ?? 0
  const runs = RESULTS.flatMap((result) =>
    under(all, `${RUNS}${result} `).map(([job, n]) => ({ job, result, n })),
  ).sort((a, b) => byName([a.job, 0], [b.job, 0]))
  return {
    buckets: JOBS_METRICS_BUCKETS,
    runs,
    durations: under(all, SECONDS).map(([job, sum]) => ({
      job,
      cumulative: JOBS_METRICS_BUCKETS.map((_, i) => of(`${BUCKET}${i} ${job}`)),
      sum,
      total: RESULTS.reduce((n, result) => n + of(`${RUNS}${result} ${job}`), 0),
    })),
    succeeded: under(all, SUCCEEDED).map(([job, at]) => ({ job, at })),
    ...(all[WAITING] === undefined ? {} : { waiting: all[WAITING] }),
    ...(all[DEAD] === undefined ? {} : { dead: all[DEAD] }),
  }
}

/** The lines of the jobs in the Prometheus text of `all`; none for an app without jobs. */
export function jobLines(all: Counts, label: (value: string) => string): string[] {
  const s = snapshotOf(all)
  const lines: string[] = []
  const metric = (name: string, type: string, help: string, values: string[]): void => {
    if (values.length > 0) lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...values)
  }
  const gauge = (name: string, help: string, n: number | undefined): void =>
    metric(name, 'gauge', help, n === undefined ? [] : [`${name} ${n}`])
  gauge('fyrqo_jobs_waiting', 'Jobs that are due and have not ended.', s.waiting)
  gauge('fyrqo_jobs_dead', 'Dead letters in the queue.', s.dead)
  metric(
    'fyrqo_job_runs_total',
    'counter',
    'Runs of jobs that ended, by job and result.',
    s.runs.map((r) => `fyrqo_job_runs_total{job="${label(r.job)}",result="${r.result}"} ${r.n}`),
  )
  metric(
    'fyrqo_job_duration_seconds',
    'histogram',
    'Time a run of a job took.',
    s.durations.flatMap(({ job, cumulative, sum, total }) => {
      const at = `job="${label(job)}"`
      return [
        ...s.buckets.map(
          (le, i) => `fyrqo_job_duration_seconds_bucket{${at},le="${le}"} ${cumulative[i] ?? 0}`,
        ),
        `fyrqo_job_duration_seconds_bucket{${at},le="+Inf"} ${total}`,
        `fyrqo_job_duration_seconds_sum{${at}} ${Number(sum.toFixed(6))}`,
        `fyrqo_job_duration_seconds_count{${at}} ${total}`,
      ]
    }),
  )
  metric(
    'fyrqo_job_last_success_timestamp_seconds',
    'gauge',
    'When a run of a job last succeeded, in Unix time.',
    s.succeeded.map(
      ({ job, at }) =>
        `fyrqo_job_last_success_timestamp_seconds{job="${label(job)}"} ${Number(at.toFixed(3))}`,
    ),
  )
  return lines
}

/** The metrics of the jobs as OTLP JSON, beside those of the requests. */
export function jobPoints(
  s: JobsSnapshot,
  at: { startTimeUnixNano: string; timeUnixNano: string },
  attributes: (of: Record<string, string>) => unknown[],
): unknown[] {
  const now = { timeUnixNano: at.timeUnixNano }
  const gauge = (name: string, description: string, n: number | undefined): unknown[] =>
    n === undefined
      ? []
      : [
          {
            name,
            description,
            unit: '{job}',
            gauge: { dataPoints: [{ ...now, asInt: String(n) }] },
          },
        ]
  return [
    ...gauge('fyrqo.jobs.waiting', 'Jobs that are due and have not ended.', s.waiting),
    ...gauge('fyrqo.jobs.dead', 'Dead letters in the queue.', s.dead),
    {
      name: 'fyrqo.job.runs',
      description: 'Runs of jobs that ended, by job and result.',
      unit: '{run}',
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: s.runs.map((r) => ({
          ...at,
          asInt: String(r.n),
          attributes: attributes({ job: r.job, result: r.result }),
        })),
      },
    },
    {
      name: 'fyrqo.job.duration',
      description: 'Time a run of a job took.',
      unit: 's',
      histogram: {
        aggregationTemporality: 2,
        dataPoints: s.durations.map((d) => ({
          ...at,
          count: String(d.total),
          sum: d.sum,
          // OTLP counts each range on its own.
          bucketCounts: [...d.cumulative, d.total].map((n, i, all) =>
            String(n - (i > 0 ? (all[i - 1] ?? 0) : 0)),
          ),
          explicitBounds: [...s.buckets],
          attributes: attributes({ job: d.job }),
        })),
      },
    },
    {
      name: 'fyrqo.job.last_success',
      description: 'When a run of a job last succeeded, in Unix time.',
      unit: 's',
      gauge: {
        dataPoints: s.succeeded.map(({ job, at }) => ({
          ...now,
          asDouble: at,
          attributes: attributes({ job }),
        })),
      },
    },
  ]
}
