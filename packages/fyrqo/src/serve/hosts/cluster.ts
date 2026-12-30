import cluster, { type Worker } from 'node:cluster'
import { availableParallelism } from 'node:os'
import { ENV_WORKERS } from '#config/defaults'
import {
  BUN_FETCHES,
  BUN_FETCHES_ENV,
  ENV_ASIDE,
  ENV_SUPERVISOR,
  SIGNAL_WAIT,
} from '#config/defaults-hosts'
import type { Asides } from '../aside.ts'
import { assertEnv } from '../env.ts'
import type { Address } from '../listen.ts'
import { type ServerLine, workerLine, workerRelay } from '../relay.ts'
import {
  CLOSE_CHANNELS,
  onSignals,
  type Running,
  STOP_WORKER,
  shutdownTimeout,
  stopSignals,
} from '../shutdown.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import {
  mayHandOn,
  perProcessWarning,
  restartDelay,
  type Workers,
  workerCount,
} from '../workers.ts'
import { availableCpu } from './allowance.ts'
import { type AsideMessage, asideMessage, KnownAsides } from './aside.ts'
import { Beside } from './aside-supervisor.ts'

/** What a worker sends the supervisor once it listens. */
const LISTENING = 'fyrqo:listening'

/** How this process takes part (RFC 0026): alone, as the supervisor of `count` workers, or as one of them. */
export interface Plan {
  role: 'alone' | 'primary' | 'worker'
  count: number
  /** The cores this process may use: the machine's over the number of workers. */
  cores: number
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
  if (cluster.isWorker) {
    // The supervisor passes the count in `FYRQO_WORKERS`.
    const count = typeof opts.workers === 'number' ? opts.workers : 1
    return { role: 'worker', count, cores: machine / count }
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
  if (count <= 1) return { role: 'alone', count: 1, cores: machine }
  const warning = perProcessWarning(count, opts.perProcess)
  if (warning) console.warn(warning)
  // A variable the app needs is missing: say so now, not once per worker in a restart loop.
  assertEnv(opts)
  return { role: 'primary', count, cores: machine / count }
}

/**
 * In a worker of this server: gives the app its line to the other workers, before anybody can ask it something, and
 * returns the server's own.
 */
export async function joinOthers(
  app: AppLike,
): Promise<(ServerLine & { id: number; asides: Asides }) | undefined> {
  if (!cluster.isWorker || process.env[ENV_SUPERVISOR] !== String(process.ppid)) return
  // A supervisor that is gone ends its workers: what can't be sent then is lost with them.
  const line = workerLine((m) => process.send?.(m, undefined, undefined, () => {}))
  process.on('message', line.receive)
  const id = cluster.worker?.id ?? process.pid
  const asides = new KnownAsides(() => tellSupervisor({ fyrqo: 'aside' }))
  process.on('message', (m: unknown) => {
    const said = asideMessage(m)
    if (said?.fyrqo === 'asides') asides.are(said.paths, id)
  })
  await app.workers?.(line)
  return { ...line, id, asides }
}

/** The socket of this process, when it is one beside the workers. */
export const asideSocket = (): string | undefined =>
  cluster.isWorker && process.env[ENV_SUPERVISOR] === String(process.ppid)
    ? process.env[ENV_ASIDE] || undefined
    : undefined

export const tellSupervisor = (message: AsideMessage): void =>
  void process.send?.(message, undefined, undefined, () => {})

/** A worker tells its supervisor it listens. */
export function listening(): void {
  if (cluster.isWorker) process.send?.(LISTENING)
}

/** A program that has the public port, with the workers behind it (RFC 0046). */
export interface InFront {
  /** What the worker in this place gets in its environment. One that starts again has the place of the one before. */
  env(place: number): Record<string, string>
  /** One of the workers has ended, before anybody hears that it is gone. */
  lost?(): void
  /** Ends it before the workers end, which it may still ask. */
  stop(): Promise<void>
  /** Ends it at once. */
  kill(): void
  /** All workers have ended. */
  done(): void
}

/** Starts a copy of this program as a worker; with `aside`, one beside them that listens at that socket (RFC 0052). */
const forkOne = (count: number, own: Record<string, string> | undefined, aside = ''): Worker =>
  cluster.fork({
    [BUN_FETCHES_ENV]: process.env[BUN_FETCHES_ENV] || String(BUN_FETCHES),
    ...own,
    [ENV_ASIDE]: aside,
    [ENV_WORKERS]: String(count),
    [ENV_SUPERVISOR]: String(process.pid),
  })

const besideWorkers = (count: number, start: (path: string) => void): Beside<Worker> =>
  new Beside(count, start, (worker, message) => worker.send(message, () => {}))

/** The server as its main process shows it. */
function runningAt(opts: { port: number; host: string }, stop: () => Promise<void>): Running {
  const shown = opts.host === '0.0.0.0' || opts.host === '::' ? 'localhost' : opts.host
  const host = shown.includes(':') ? `[${shown}]` : shown
  return { url: new URL(`http://${host}:${opts.port}/`), port: opts.port, stop }
}

/**
 * Starts `count` copies of this program as workers sharing the port (`node:cluster`: the same script, with
 * `FYRQO_WORKERS` set), starts another when one dies, and stops them together on a signal or `stop()`.
 * `ready` resolves once every worker listens; it rejects when one stops before any has.
 */
export function supervise(
  count: number,
  opts: ServeOptions & { port: number; host: string },
  front?: InFront,
): { running: Running; ready: Promise<void> } {
  /** The one stop, once it has begun. */
  let stopped: Promise<void> | undefined
  let served = false
  /** The workers whose process has not ended. `cluster.workers` keeps one until its channel is closed too. */
  const alive = new Set<Worker>()
  /** The workers that listen. */
  const up = new Set<Worker>()
  let ready = (): void => {}
  let failed = (_: Error): void => {}
  const started = new Promise<void>((resolve, reject) => {
    ready = resolve
    failed = reject
  })
  const end = (): void => {
    front?.kill()
    for (const w of alive) w.process.kill('SIGKILL')
  }
  let allGone = (): void => {}
  const relay = workerRelay<Worker>((worker, m) => worker.send(m, () => {}))
  const places = new Map<Worker, number>()
  const beside = mayHandOn(opts) ? besideWorkers(count, (path) => fork(0, path)) : undefined
  const fork = (place: number, aside?: string): void => {
    const worker = forkOne(count, front?.env(place), aside)
    alive.add(worker)
    if (aside) beside?.own.add(worker)
    else places.set(worker, place)
    worker.on('message', (m: unknown) => {
      // Its last messages can come after its end: it uses nothing any more.
      if (m !== LISTENING) {
        if (alive.has(worker) && !beside?.heard(worker, m, up)) relay.receive(worker, m)
        return
      }
      if (beside?.own.has(worker)) return void up.add(worker)
      served = true
      if (up.add(worker).size === count) ready()
      beside?.greet(worker)
    })
    // `node:cluster` answers a worker that has just ended (`EPIPE`): its exit says the rest. One that could not be
    // started has no exit.
    worker.on('error', (e) => {
      if (worker.process.pid === undefined) gone(worker, e.message)
    })
  }
  /** A worker ended that nobody asked to: another in its place, or the end of a start that cannot succeed. */
  const lost = (worker: Worker, how: string | number): void => {
    if (stopped) return
    if (!served) {
      // One that can't start (a port in use, an error at start) would only fail again.
      const why = new Error(`[fyrqo] a worker stopped (${how}) before the server listened`)
      console.error(why.message)
      process.exitCode = 1
      failed(why)
      void stop()
      return
    }
    console.error(`[fyrqo] worker ${worker.process.pid} stopped (${how}): starting another`)
    const place = places.get(worker) ?? 0
    places.delete(worker)
    setTimeout(() => {
      if (!stopped) fork(place)
    }, restartDelay(opts))
  }
  const gone = (worker: Worker, how: string | number): void => {
    alive.delete(worker)
    up.delete(worker)
    front?.lost?.()
    relay.gone(worker)
    if (beside?.ended(worker, stopped ? undefined : `process ${worker.process.pid}`, how)) {
      if (stopped && alive.size === 0) allGone()
    } else if (stopped) {
      if (alive.size === 0) allGone()
    } else if (!served && (how === 0 || stopSignals(opts).includes(String(how)))) {
      // The signal went to the whole group, and this process may hear of its own only after the worker's end. A worker
      // that has heard it itself, in `onStart`, ends with code 0.
      setTimeout(lost, SIGNAL_WAIT, worker, how)
    } else lost(worker, how)
  }
  cluster.on('exit', (worker, code, signal) => gone(worker, signal ?? code))
  const endWorkers = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (alive.size === 0) return resolve()
      // Each worker drains as one server does; past its timeout, and a second, what is left is ended.
      const late = setTimeout(end, shutdownTimeout(opts) + 1000)
      allGone = () => {
        clearTimeout(late)
        resolve()
      }
      // By message: a signal may be one the workers don't handle (`server.shutdown.signals`), and on Windows it ends
      // them at once. A worker that doesn't listen yet has nothing in flight, and no ear for the message.
      for (const w of alive) {
        if (up.has(w)) w.send(STOP_WORKER, () => {})
        else w.process.kill('SIGTERM')
      }
    })
  const allDone = (): void => {
    front?.done()
    beside?.done()
  }
  const stop = (): Promise<void> => {
    if (stopped) return stopped
    // It may still ask the workers while it answers what it has.
    if (front) for (const w of up) w.send(CLOSE_CHANNELS, () => {})
    stopped = (front ? front.stop().then(endWorkers) : endWorkers()).finally(allDone)
    return stopped
  }
  // Before there is a worker: from then on a signal ends them all, with the code of any other stop.
  onSignals(opts, stop, { end })
  for (let i = 0; i < count; i++) fork(i)
  return { running: runningAt(opts, stop), ready: started }
}
