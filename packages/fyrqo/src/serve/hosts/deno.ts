import { SERVER_RESERVE, WORKER_RESTART_DELAY } from '#config/defaults'
import { hasMethods, isRecord } from '#config/guards'
import { withDeployArgs } from '../args.ts'
import type { CpuClock } from '../capacity.ts'
import { serveJobsOnly } from '../jobs.ts'
import { createServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import { tlsNotes } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { SocketShim } from '../websocket.ts'
import { perProcessWarning, workerCount } from '../workers.ts'
import { inspectorProfiler } from './inspector.ts'

interface DenoServer {
  addr: { hostname: string; port: number }
  shutdown(): Promise<void>
  finished: Promise<void>
}
interface DenoSocket {
  send(t: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, fn: (e: { data: unknown }) => void): void
}
interface DenoLike {
  build: { os: string }
  mainModule: string
  readTextFileSync(path: string): string
  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number }
  upgradeWebSocket(request: Request): { socket: DenoSocket; response: Response }
  serve(
    options: {
      port: number
      hostname: string
      signal?: AbortSignal
      onListen?: () => void
      reusePort?: boolean
      cert?: string
      key?: string
    },
    handler: (request: Request, info: { remoteAddr: { hostname: string } }) => Promise<Response>,
  ): DenoServer
}

/** Whether `v` is the `Deno` global, with what this host uses of it (the types here don't declare it). */
const isDeno = (v: unknown): v is DenoLike =>
  isRecord(v) &&
  isRecord(v.build) &&
  typeof v.build.os === 'string' &&
  typeof v.mainModule === 'string' &&
  hasMethods(v, 'readTextFileSync', 'memoryUsage', 'upgradeWebSocket', 'serve')

/** The `Deno` global; `serveDeno` runs on Deno only. */
function denoGlobal(): DenoLike {
  const deno: unknown = Reflect.get(globalThis, 'Deno')
  if (isDeno(deno)) return deno
  throw new Error('serveDeno runs on Deno: `Deno` is missing or not the one it knows')
}

/** A worker thread of this server is named `fyrqo-worker:<count>`. */
const WORKER_NAME = 'fyrqo-worker:'
const STOP = 'fyrqo:stop'
const STOPPED = 'fyrqo:stopped'

/** The count, in a worker thread this server started; `undefined` in the main thread. */
function threadCount(): number | undefined {
  const name: unknown = Reflect.get(globalThis, 'name')
  return typeof name === 'string' && name.startsWith(WORKER_NAME)
    ? Number(name.slice(WORKER_NAME.length))
    : undefined
}

/** Calls a function of the worker scope (`postMessage`, `close`), where there is one. */
function scope(name: string, ...args: unknown[]): void {
  const fn: unknown = Reflect.get(globalThis, name)
  if (typeof fn === 'function') Reflect.apply(fn, globalThis, args)
}

/** The process's CPU time (all threads), from Deno's `process.cpuUsage`. */
function denoCpu(): CpuClock | undefined {
  const proc: unknown = Reflect.get(globalThis, 'process')
  const fn: unknown =
    typeof proc === 'object' && proc !== null ? Reflect.get(proc, 'cpuUsage') : undefined
  if (typeof fn !== 'function') return undefined
  return () => {
    const u: unknown = Reflect.apply(fn, proc, [])
    return typeof u === 'object' && u !== null
      ? Number(Reflect.get(u, 'user')) + Number(Reflect.get(u, 'system'))
      : 0
  }
}

/**
 * Deno's parallel serving: `count - 1` worker threads run the main module again, each serving the same port
 * (`reusePort`, spread over them by Linux). One that fails is started again; `stop` drains them all.
 */
function threads(count: number, main: string, timeout: number): { stop(): Promise<void> } {
  let stopping = false
  const live = new Set<Worker>()
  const start = (): void => {
    const worker = new Worker(main, { type: 'module', name: `${WORKER_NAME}${count}` })
    live.add(worker)
    worker.addEventListener('error', (e) => {
      e.preventDefault()
      live.delete(worker)
      worker.terminate()
      if (stopping) return
      console.error('[fyrqo] a worker thread failed: starting another')
      setTimeout(start, WORKER_RESTART_DELAY)
    })
  }
  for (let i = 1; i < count; i++) start()
  const ended = (worker: Worker): Promise<void> =>
    new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(late)
        worker.terminate()
        resolve()
      }
      const late = setTimeout(done, timeout)
      worker.addEventListener('message', (e) => {
        if (e.data === STOPPED) done()
      })
      worker.postMessage(STOP)
    })
  return {
    stop: async () => {
      stopping = true
      await Promise.all([...live].map(ended))
    },
  }
}

/**
 * Runs `app` with `Deno.serve`. With `workers` above 1 (on Linux), worker threads serve the same port beside this
 * one, and the `Running` it returns stops them all.
 */
export function serveDeno(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Running {
  const deno = denoGlobal()
  const opts = withDeployArgs(options, argv)
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'deno' })
  const inThread = threadCount()
  const cores = Math.max(1, navigator.hardwareConcurrency || 1)
  let count = inThread ?? 1
  if (inThread === undefined) {
    const plan = workerCount(opts.workers, opts.port, {
      cores,
      noSharedPort:
        deno.build.os === 'linux'
          ? null
          : `Deno on ${deno.build.os} gives every connection to one of the servers sharing a port`,
    })
    if (plan.note) console.warn(plan.note)
    count = plan.count
    const warning = perProcessWarning(count, opts.perProcess)
    if (warning) console.warn(warning)
  }
  const cpu = (opts.reserve ?? SERVER_RESERVE) > 0 ? denoCpu() : undefined
  if (!cpu && inThread === undefined && (opts.reserve ?? SERVER_RESERVE) > 0)
    console.warn("[fyrqo] this host can't read the process's CPU time: server.reserve is off")
  // Deno has no heap snapshot API for a running program: readings only. CPU profiles come from its `node:inspector`
  // where that has a session; where not, the endpoint answers 501 with Deno's reason. The threads share one process,
  // so its CPU time is measured against every core.
  const server = createServer(app, opts, {
    host: 'deno',
    memory: { read: () => deno.memoryUsage() },
    profiler: inspectorProfiler,
    cpu,
    cores,
  })
  if (opts.tls && inThread === undefined) tlsNotes(opts.tls, 'Deno', { http2: true, reload: false })
  const abort = new AbortController()
  const ds = deno.serve(
    {
      port: opts.port,
      hostname: opts.host,
      signal: abort.signal,
      onListen: () => {},
      ...(count > 1 ? { reusePort: true } : {}),
      // HTTPS: Deno picks HTTP/2 or HTTP/1.1 per connection; it reads the files at start.
      ...(opts.tls
        ? { cert: deno.readTextFileSync(opts.tls.cert), key: deno.readTextFileSync(opts.tls.key) }
        : {}),
    },
    (request, info) =>
      server.fetch(request, {
        remoteAddress: info.remoteAddr.hostname,
        upgradeWebSocket: (req) => {
          const { socket, response } = deno.upgradeWebSocket(req)
          const shim = new SocketShim()
          socket.addEventListener('open', () =>
            shim.open(
              (t) => socket.send(t),
              (c, r) => socket.close(c, r),
            ),
          )
          socket.addEventListener('message', (e) => shim.message(e.data))
          socket.addEventListener('close', () => shim.ended())
          return { socket: shim, response }
        },
      }),
  )
  const shown = opts.host === '0.0.0.0' ? 'localhost' : opts.host
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL(`${opts.tls ? 'https' : 'http'}://${shown}:${ds.addr.port}/`),
    port: ds.addr.port,
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          // Stops accepting and resolves when in-flight requests are done.
          await Promise.all([ds.shutdown(), others?.stop()])
        },
        () => abort.abort(),
      ),
  }
  const others =
    inThread === undefined && count > 1
      ? threads(count, deno.mainModule, shutdownTimeout(opts))
      : null
  if (inThread === undefined) removeSignals = onSignals(opts, running.stop)
  // A thread stops when the main one asks.
  else
    globalThis.addEventListener('message', (e) => {
      if (e instanceof MessageEvent && e.data === STOP)
        void running.stop().then(() => {
          scope('postMessage', STOPPED)
          scope('close')
        })
    })
  return running
}
