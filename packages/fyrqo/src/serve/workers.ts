import { ENV_WORKERS, SERVER_ASIDE, SERVER_RESERVE, WORKER_RESTART_DELAY } from '#config/defaults'

/** `server.workers`: `'auto'` (every core the process may use) or a count. */
export type Workers = 'auto' | number

/** A `--workers` or `FYRQO_WORKERS` value: `auto` or a whole number from 1; `undefined` for anything else. */
export function parseWorkers(value: string): Workers | undefined {
  if (value === 'auto') return 'auto'
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 ? n : undefined
}

/** `server.restartDelay`: milliseconds before a worker that died is started again. */
export function restartDelay(opts: { restartDelay?: number | undefined }): number {
  return Math.max(0, opts.restartDelay ?? WORKER_RESTART_DELAY)
}

/** What the host can do: the cores this process may use, and whether processes can share one port. */
export interface Machine {
  cores: number
  /** `null`: they can. A reason when they can't (said when a count above 1 is asked for). */
  noSharedPort: string | null
  /** What the person who starts the server can do about it: then it is said for `'auto'` too. */
  fix?: string
}

/**
 * How many worker processes to start for `workers` on `port`, and a note to print when the choice can't be
 * followed (the server starts anyway, with one). Port `0` picks a free port in each process, so it runs one.
 */
export function workerCount(
  workers: Workers,
  port: number,
  machine: Machine,
  perProcess: readonly string[] = [],
): { count: number; note?: string } {
  const wanted = workers === 'auto' ? Math.max(1, machine.cores) : workers
  if (wanted <= 1) return { count: 1 }
  if (workers === 'auto' && perProcess.includes('sse'))
    return {
      count: 1,
      note: '[fyrqo] workers: using one process for SSE session affinity. Set server.workers explicitly with a sticky host or use WebSocket only.',
    }
  if (port === 0)
    return workers === 'auto'
      ? { count: 1 }
      : {
          count: 1,
          note: `[fyrqo] workers: ${wanted} needs a fixed port (port 0 picks a different free port in each process): running 1.`,
        }
  if (machine.noSharedPort !== null)
    return workers === 'auto' && !machine.fix
      ? { count: 1 }
      : {
          count: 1,
          note: `[fyrqo] workers: ${wanted} needs processes that share a port, and ${machine.noSharedPort}: running 1. ${machine.fix ?? 'Run more instances behind a proxy, or use the Rust runtime, to use more cores.'}`,
        }
  return { count: wanted }
}

/** What reaches the clients, the jobs or the streams of its own process only: from a process beside, it reaches nobody. */
const OWN_ONLY = ['channels', 'sse', 'jobs']

/** Whether the workers may hand long calculations to processes beside them (RFC 0052). */
export const mayHandOn = (opts: {
  aside?: boolean | undefined
  reserve?: number | undefined
  perProcess?: readonly string[] | undefined
}): boolean =>
  (opts.aside ?? SERVER_ASIDE) &&
  // The same looks tell that a worker is late.
  (opts.reserve ?? SERVER_RESERVE) > 0 &&
  !opts.perProcess?.some((kept) => OWN_ONLY.includes(kept))

const SHARED_KV = "`data.kv: { driver: 'sqlite', path: 'state.db' }`"
const PUBSUB = '`drivers.pubsub` in src/hooks.ts'

/** What each `perProcess` entry is, and what shares it. */
const STATE: Record<string, { what: string; share?: string[] }> = {
  kv: { what: "`ctx.kv`'s memory store", share: [SHARED_KV] },
  db: { what: "`ctx.db`'s SQLite database in memory", share: ['a file as `path` in `data.db`'] },
  rateLimit: { what: 'rate limit counts (each worker counts its own)', share: [SHARED_KV] },
  idempotency: {
    what: 'idempotency keys (a retry that reaches another worker runs again)',
    share: [SHARED_KV],
  },
  sessions: { what: 'sessions (another worker does not know the visitor)', share: [SHARED_KV] },
  webhooks: {
    what: 'webhook deliveries it has seen (a copy passes at another worker)',
    share: ['`store: ctx.kv` in `verifyWebhook()`', SHARED_KV],
  },
  channels: {
    what: 'realtime channels (a message reaches the clients of its own worker only)',
    share: [PUBSUB],
  },
  sse: { what: 'SSE session tokens (POSTs must reach the worker that opened the stream)' },
  jobs: {
    what: 'the memory job queue (each runs its own jobs, and its own schedules: they run once per worker)',
    share: ["`jobs: { driver: 'database' }`"],
  },
}

/**
 * The one warning a server with more than one worker prints when the app keeps state in a process's memory
 * (`perProcess`, from the build): what is split and how to share it. `undefined` when nothing is.
 */
export function perProcessWarning(
  count: number,
  perProcess: readonly string[] = [],
): string | undefined {
  const known = perProcess.flatMap((k) => STATE[k] ?? [])
  if (count <= 1 || known.length === 0) return undefined
  const shares = [...new Set(known.flatMap((s) => s.share ?? []))]
  const share = shares.length > 0 ? `To share them: ${shares.join(', ')}; or set` : 'Set'
  return `[fyrqo] ${count} workers, and each keeps its own ${known.map((s) => s.what).join(', ')}. ${share} \`server.workers: 1\` (or ${ENV_WORKERS}=1) to run one process.`
}
