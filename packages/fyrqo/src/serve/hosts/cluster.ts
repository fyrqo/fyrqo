import cluster, { type Worker } from 'node:cluster'
import { availableParallelism } from 'node:os'
import { cpuUsage } from 'node:process'
import { ENV_WORKERS, SERVER_RESERVE } from '#config/defaults'
import { ENV_SUPERVISOR } from '#config/defaults-hosts'
import type { CpuClock } from '../capacity.ts'
import { assertEnv } from '../env.ts'
import type { Address } from '../listen.ts'
import { workerLine, workerRelay } from '../relay.ts'
import { onSignals, type Running, STOP_WORKER, shutdownTimeout } from '../shutdown.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { perProcessWarning, restartDelay, type Workers, workerCount } from '../workers.ts'
import { availableCpu } from './allowance.ts'

/** What a worker sends the supervisor once it listens. */
const LISTENING = 'fyrqo:listening'

/** The CPU time this process has used (all its threads), in microseconds. */
const processCpu: CpuClock = () => {
  const u = cpuUsage()
  return u.user + u.system
}

/** What `server.reserve` measures with: `undefined`, said once, where the CPU time can't be read. */
function cpuClock(reserve: number): CpuClock | undefined {
  if (reserve <= 0) return undefined
  try {
    processCpu()
    return processCpu
  } catch {
    console.warn("[fyrqo] this host can't read the process's CPU time: server.reserve is off")
    return undefined
  }
}

/** How this process takes part (RFC 0026): alone, as the supervisor of `count` workers, or as one of them. */
export interface Plan {
  role: 'alone' | 'primary' | 'worker'
  count: number
  /** The cores this process may use: the machine's over the number of workers. */
  cores: number
  cpu: CpuClock | undefined
}

/**
 * The plan for `opts` on a host where processes can share a port unless `noSharedPort` says why not. The supervisor
 * prints the notes (a count it can't follow, state each worker keeps alone) once; it never refuses to start.
 */
export function plan(
  opts: ServeOptions & { port: number; workers: Workers; addresses?: readonly Address[] },
  noSharedPort: string | null,
): Plan {
  const machine = availableCpu(Math.max(1, availableParallelism()))
  const cpu = cpuClock(opts.reserve ?? SERVER_RESERVE)
  if (cluster.isWorker) {
    // The supervisor passes the count in `FYRQO_WORKERS`.
    const count = typeof opts.workers === 'number' ? opts.workers : 1
    return { role: 'worker', count, cores: machine / count, cpu }
  }
  // An address on port 0 gets a different free port in each process: one process then.
  const anyPort = opts.addresses?.some((a) => a.kind === 'tcp' && a.port === 0) ?? opts.port === 0
  const port = anyPort ? 0 : opts.port || 1
  const { count, note } = workerCount(
    opts.workers,
    port,
    {
      cores: Math.max(1, Math.ceil(machine)),
      noSharedPort,
    },
    opts.perProcess,
  )
  if (note) console.warn(note)
  if (count <= 1) return { role: 'alone', count: 1, cores: machine, cpu }
  const warning = perProcessWarning(count, opts.perProcess)
  if (warning) console.warn(warning)
  // A variable the app needs is missing: say so now, not once per worker in a restart loop.
  assertEnv(opts)
  return { role: 'primary', count, cores: machine / count, cpu }
}

/** In a worker of this server: gives the app its line to the other workers, before anybody can ask it something. */
export async function joinOthers(app: AppLike): Promise<void> {
  if (!cluster.isWorker || process.env[ENV_SUPERVISOR] !== String(process.ppid)) return
  // A supervisor that is gone ends its workers: what can't be sent then is lost with them.
  const line = workerLine((m) => process.send?.(m, undefined, undefined, () => {}))
  process.on('message', line.receive)
  await app.workers?.(line)
}

/** A worker tells its supervisor it listens. */
export function listening(): void {
  if (cluster.isWorker) process.send?.(LISTENING)
}

/**
 * Starts `count` copies of this program as workers sharing the port (`node:cluster`: the same script, with
 * `FYRQO_WORKERS` set), starts another when one dies, and stops them together on a signal or `stop()`.
 * `ready` resolves once every worker listens; it rejects when one stops before any has.
 */
export function supervise(
  count: number,
  opts: ServeOptions & { port: number; host: string },
): { running: Running; ready: Promise<void> } {
  /** The one stop, once it has begun. */
  let stopped: Promise<void> | undefined
  let served = false
  /** The workers that listen. */
  const up = new Set<Worker>()
  let ready = (): void => {}
  let failed = (_: Error): void => {}
  const started = new Promise<void>((resolve, reject) => {
    ready = resolve
    failed = reject
  })
  const alive = (): Worker[] => Object.values(cluster.workers ?? {}).filter((w) => w !== undefined)
  const end = (): void => {
    for (const w of alive()) w.process.kill('SIGKILL')
  }
  let allGone = (): void => {}
  const relay = workerRelay<Worker>((worker, m) => worker.send(m, () => {}))
  const fork = (): void => {
    const worker = cluster.fork({
      [ENV_WORKERS]: String(count),
      [ENV_SUPERVISOR]: String(process.pid),
    })
    worker.on('message', (m: unknown) => {
      if (m !== LISTENING) return relay.receive(worker, m)
      served = true
      if (up.add(worker).size === count) ready()
    })
  }
  cluster.on('exit', (worker, code, signal) => {
    up.delete(worker)
    relay.gone(worker)
    if (stopped) {
      if (alive().length === 0) allGone()
      return
    }
    if (!served) {
      // One that can't start (a port in use, an error at start) would only fail again.
      const why = new Error(
        `[fyrqo] a worker stopped (${signal ?? code}) before the server listened`,
      )
      console.error(why.message)
      process.exitCode = 1
      failed(why)
      void stop()
      return
    }
    console.error(
      `[fyrqo] worker ${worker.process.pid} stopped (${signal ?? code}): starting another`,
    )
    setTimeout(() => {
      if (!stopped) fork()
    }, restartDelay(opts))
  })
  const stop = (): Promise<void> => {
    stopped ??= new Promise<void>((resolve) => {
      if (alive().length === 0) return resolve()
      // Each worker drains as one server does; past its timeout, and a second, what is left is ended.
      const late = setTimeout(end, shutdownTimeout(opts) + 1000)
      allGone = () => {
        clearTimeout(late)
        resolve()
      }
      // By message: a signal may be one the workers don't handle (`server.shutdown.signals`), and on Windows it ends
      // them at once. A worker that doesn't listen yet has nothing in flight, and no ear for the message.
      for (const w of alive()) {
        if (up.has(w)) w.send(STOP_WORKER, () => {})
        else w.process.kill('SIGTERM')
      }
    })
    return stopped
  }
  for (let i = 0; i < count; i++) fork()
  const shown = opts.host === '0.0.0.0' || opts.host === '::' ? 'localhost' : opts.host
  const running: Running = {
    url: new URL(`http://${shown.includes(':') ? `[${shown}]` : shown}:${opts.port}/`),
    port: opts.port,
    stop,
  }
  onSignals(opts, stop, { end })
  return { running, ready: started }
}
