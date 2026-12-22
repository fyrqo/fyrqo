import cluster from 'node:cluster'
import { availableParallelism } from 'node:os'
import { cpuUsage } from 'node:process'
import { ENV_WORKERS, SERVER_RESERVE } from '#config/defaults'
import type { CpuClock } from '../capacity.ts'
import { assertEnv } from '../env.ts'
import type { Address } from '../listen.ts'
import { onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import type { ServeOptions } from '../types.ts'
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
  let stopping = false
  let served = false
  let up = 0
  let ready = (): void => {}
  let failed = (_: Error): void => {}
  const started = new Promise<void>((resolve, reject) => {
    ready = resolve
    failed = reject
  })
  const alive = (): number => Object.keys(cluster.workers ?? {}).length
  let stopped = (): void => {}
  const fork = (): void => {
    const worker = cluster.fork({ [ENV_WORKERS]: String(count) })
    worker.on('message', (m: unknown) => {
      if (m !== LISTENING) return
      served = true
      if (++up === count) ready()
    })
  }
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) {
      if (alive() === 0) stopped()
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
    setTimeout(fork, restartDelay(opts))
  })
  const stop = (): Promise<void> => {
    stopping = true
    if (alive() === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      // Each worker drains as one server does; past its timeout, and a second, what is left is ended.
      const late = setTimeout(() => {
        for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGKILL')
      }, shutdownTimeout(opts) + 1000)
      stopped = () => {
        clearTimeout(late)
        resolve()
      }
      for (const w of Object.values(cluster.workers ?? {})) w?.process.kill('SIGTERM')
    })
  }
  for (let i = 0; i < count; i++) fork()
  const shown = opts.host === '0.0.0.0' || opts.host === '::' ? 'localhost' : opts.host
  const running: Running = {
    url: new URL(`http://${shown.includes(':') ? `[${shown}]` : shown}:${opts.port}/`),
    port: opts.port,
    stop,
  }
  onSignals(opts, stop)
  return { running, ready: started }
}
