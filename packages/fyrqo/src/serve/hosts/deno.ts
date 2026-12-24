import { SERVER_RESERVE } from '#config/defaults'
import { DENO_DRAIN_INTERVAL } from '#config/defaults-hosts'
import { hasMethods, isRecord } from '#config/guards'
import { withDeployArgs } from '../args.ts'
import type { CpuClock } from '../capacity.ts'
import { serveJobsOnly } from '../jobs.ts'
import { type Address, addressText, certificateNames } from '../listen.ts'
import { keepLogging } from '../log.ts'
import { workerLine, workerRelay } from '../relay.ts'
import { type Connection, serverWith } from '../server.ts'
import {
  drainAndClose,
  onSignals,
  type Running,
  shutdownTimeout,
  startOrClose,
} from '../shutdown.ts'
import { tlsNotes } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { SocketShim } from '../websocket.ts'
import { type Machine, perProcessWarning, restartDelay, workerCount } from '../workers.ts'
import { availableCpu } from './allowance.ts'
import { loadTls } from './certs.ts'
import { inspectorProfiler } from './inspector.ts'
import { clearSocketFiles } from './listeners.ts'

interface DenoServer {
  addr: { hostname?: string; port?: number; path?: string }
  shutdown(): Promise<void>
  finished: Promise<void>
}
interface DenoSocket {
  readonly bufferedAmount?: number
  send(t: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, fn: (e: { data: unknown }) => void): void
}
interface DenoLike {
  build: { os: string }
  /** Not in a worker thread. */
  mainModule?: string
  /** With `--unstable-net` only, as `reusePort`. */
  listenDatagram?: unknown
  readTextFileSync(path: string): string
  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number }
  upgradeWebSocket(request: Request): { socket: DenoSocket; response: Response }
  listen(options: { port: number; hostname: string }): { close(): void }
  serve(
    options: {
      port?: number
      hostname?: string
      /** A Unix socket's path, in place of `port` and `hostname`. */
      path?: string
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
  hasMethods(v, 'readTextFileSync', 'memoryUsage', 'upgradeWebSocket', 'listen', 'serve')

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

/** Whether servers in several threads can share a port. Without its flag, Deno ends a process that asks for it. */
function sharedPort({ build, listenDatagram }: DenoLike): Pick<Machine, 'noSharedPort' | 'fix'> {
  if (build.os !== 'linux')
    return {
      noSharedPort: `Deno on ${build.os} gives every connection to one of the servers sharing a port`,
    }
  if (typeof listenDatagram === 'function') return { noSharedPort: null }
  return {
    noSharedPort: 'Deno shares one with `--unstable-net` only',
    fix: 'Start it with `deno run --unstable-net` to use every core.',
  }
}

/** Compute the worker plan once, in the main thread, before opening shared listeners. */
function mainThreadCount(
  opts: ReturnType<typeof withDeployArgs>,
  deno: DenoLike,
  cores: number,
): number {
  const plan = workerCount(
    opts.workers,
    opts.port,
    {
      cores: Math.max(1, Math.ceil(cores)),
      ...(opts.addresses.some((a) => a.kind === 'tcp')
        ? sharedPort(deno)
        : { noSharedPort: 'a Unix socket is open in one thread only' }),
    },
    opts.perProcess,
  )
  if (plan.note) console.warn(plan.note)
  const warning = perProcessWarning(plan.count, opts.perProcess)
  if (warning) console.warn(warning)
  return plan.count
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

/** A thread, as the main one writes to it. */
type Peer = Pick<Worker, 'postMessage'>

/**
 * Gives the app of this thread its line to the other threads, before anybody can ask it something. The main thread is
 * one of them, and passes on what any of them tells: it has the `relay`.
 */
async function joinThreads(app: AppLike, relay?: ReturnType<typeof workerRelay<Peer>>) {
  const line = workerLine((m) => (relay ? relay.receive(main, m) : scope('postMessage', m)))
  const main: Peer = { postMessage: line.receive }
  if (!relay)
    globalThis.addEventListener('message', (e) => {
      if (e instanceof MessageEvent) line.receive(e.data)
    })
  await app.workers?.(line)
}

/**
 * Deno's parallel serving: `count - 1` worker threads run the main module again, each serving the same port
 * (`reusePort`, spread over them by Linux). One that fails is started again; `stop` drains them all.
 */
function threads(
  count: number,
  main: string,
  timeout: number,
  delay: number,
  relay: ReturnType<typeof workerRelay<Peer>>,
): { stop(): Promise<void> } {
  let stopping = false
  const live = new Set<Worker>()
  const start = (): void => {
    if (stopping) return
    const worker = new Worker(main, { type: 'module', name: `${WORKER_NAME}${count}` })
    live.add(worker)
    worker.addEventListener('message', (e) => relay.receive(worker, e.data))
    worker.addEventListener('error', (e) => {
      e.preventDefault()
      live.delete(worker)
      relay.gone(worker)
      worker.terminate()
      if (stopping) return
      console.error('[fyrqo] a worker thread failed: starting another')
      setTimeout(start, delay)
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
 * `response` as `Deno.serve` may have it. Over HTTP/2 it sends the body of an answer to `HEAD`, which ends the client's
 * whole session. The app's answers have none, but the server's own do (a health check, a handler that threw).
 */
function forDeno(request: Request, response: Response): Response {
  if (request.method !== 'HEAD' || !response.body) return response
  void response.body.cancel().catch(() => {})
  return new Response(null, response)
}

/**
 * The addresses of `list` that a thread opens itself. Deno has no sockets for IPv6 alone: its `[::]` takes IPv4 too, and
 * so the place of `0.0.0.0` on the same port. A Unix socket's path has one listener, in the main thread.
 */
function ownAddresses(list: readonly Address[], main: boolean): Address[] {
  const forBoth = (port: number): boolean =>
    list.some((a) => a.kind === 'tcp' && a.host === '::' && a.port === port && a.v6Only === true)
  return list.filter((a) => (a.kind === 'unix' ? main : a.host !== '0.0.0.0' || !forBoth(a.port)))
}

/** A visitor's address. The `[::]` that takes the place of `0.0.0.0` too writes IPv4 as `::ffff:192.0.2.1`. */
const visitor = (hostname: string | undefined, socket: Address): string | undefined =>
  socket.kind === 'tcp' && socket.v6Only ? hostname?.replace(/^::ffff:(?=\d+\.)/, '') : hostname

/** What `Deno.serve` calls: the server's `fetch`, with the connection's facts and Deno's WebSocket upgrade. */
function denoHandler(server: ReturnType<typeof serverWith>, deno: DenoLike) {
  return (extra: Partial<Connection>, socket: Address) =>
    async (request: Request, info: { remoteAddr: { hostname?: string } }): Promise<Response> => {
      const response = await server.fetch(request, {
        remoteAddress: visitor(info.remoteAddr.hostname, socket),
        ...extra,
        upgradeWebSocket: () => {
          const { socket, response } = deno.upgradeWebSocket(request)
          const shim = new SocketShim()
          // Deno says how much waits, and has no event for what has gone.
          shim.drained = (fn) => void setTimeout(fn, DENO_DRAIN_INTERVAL)
          socket.addEventListener('open', () =>
            shim.open(
              (t) => socket.send(t),
              (c, r) => socket.close(c, r),
              () => socket.bufferedAmount ?? 0,
            ),
          )
          socket.addEventListener('message', (e) => shim.message(e.data))
          socket.addEventListener('close', () => shim.ended())
          return { socket: shim, response }
        },
      })
      return forDeno(request, response)
    }
}

/** The URL of the first TCP address (`localhost` for one on every interface). */
function firstUrl(first: DenoServer | undefined, secure: boolean): URL {
  const name = first?.addr.hostname
  const shown = !name || name === '0.0.0.0' || name === '::' ? 'localhost' : name
  const host = shown.includes(':') ? `[${shown}]` : shown
  return new URL(`${secure ? 'https' : 'http'}://${host}:${first?.addr.port ?? 0}/`)
}

/** Where the server listens for `address`, with the port that its `Deno.serve` got. */
function boundText(ds: DenoServer | undefined, address: Address): string {
  if (address.kind === 'unix') return addressText(address)
  return addressText({ ...address, port: ds?.addr.port ?? address.port })
}

/**
 * Runs `app` with `Deno.serve`. With `workers` above 1 (on Linux), worker threads serve the same port beside this
 * one, and the `Running` it returns stops them all.
 */
export async function serveDeno(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Promise<Running> {
  const deno = denoGlobal()
  keepLogging()
  const opts = withDeployArgs(options, argv)
  if (opts.limits?.headersTimeout !== undefined || opts.limits?.requestTimeout !== undefined)
    console.warn(
      '[fyrqo] Deno uses native request timeouts. Configure headersTimeout and requestTimeout on a Node listener or at your reverse proxy.',
    )
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'deno' })
  // `Deno.serve` hands over requests, never the connection's first bytes: a PROXY header can't be read.
  if (opts.proxyProtocol)
    throw new Error(
      "[fyrqo] server.proxyProtocol: Deno.serve can't read PROXY protocol headers. Run on Bun, Node or the Rust server.",
    )
  const inThread = threadCount()
  const cores = availableCpu(Math.max(1, navigator.hardwareConcurrency || 1))
  const count = inThread ?? mainThreadCount(opts, deno, cores)
  const cpu = (opts.reserve ?? SERVER_RESERVE) > 0 ? denoCpu() : undefined
  if (!cpu && inThread === undefined && (opts.reserve ?? SERVER_RESERVE) > 0)
    console.warn("[fyrqo] this host can't read the process's CPU time: server.reserve is off")
  // Deno has no heap snapshot API for a running program: readings only. CPU profiles come from its `node:inspector`
  // where that has a session; where not, the endpoint answers 501 with Deno's reason. The threads share one process,
  // so its CPU time is measured against every core.
  const relay = workerRelay<Peer>((peer, m) => peer.postMessage(m))
  if (count > 1) await joinThreads(app, inThread === undefined ? relay : undefined)
  const server = serverWith(app, opts, {
    host: 'deno',
    memory: { read: () => deno.memoryUsage() },
    profiler: import.meta.fyrqoHostProfile !== false ? inspectorProfiler : undefined,
    cpu,
    cores,
  })
  if (inThread === undefined) for (const note of opts.notes) console.warn(note)
  const tls = opts.tls
    ? await loadTls(opts.tls, certificateNames(opts.addresses), opts.env)
    : undefined
  // `Deno.serve` has no option to ask for a client certificate: `require` stops here, `request` is said.
  if (tls && inThread === undefined)
    tlsNotes(tls, 'Deno', { http2: true, reload: false, clientCert: false })
  const abort = new AbortController()
  const handler = denoHandler(server, deno)
  const open = (address: Address, extra: Partial<Connection>, secure: boolean): DenoServer => {
    const shared = count > 1 && address.kind === 'tcp'
    try {
      // The threads share the port, also with those of another server. Asked for alone, a taken one stops the start.
      if (shared && inThread === undefined)
        deno.listen({ port: address.port, hostname: address.host }).close()
      return deno.serve(
        {
          ...(address.kind === 'unix'
            ? { path: address.path }
            : { port: address.port, hostname: address.host }),
          signal: abort.signal,
          onListen: () => {},
          ...(shared ? { reusePort: true } : {}),
          // HTTPS: Deno picks HTTP/2 or HTTP/1.1 per connection; it reads the certificate at start.
          ...(secure && tls ? { cert: tls.cert, key: tls.key } : {}),
        },
        handler(extra, address),
      )
    } catch (e) {
      throw new Error(
        `[fyrqo] can't listen on ${addressText(address)}: ${e instanceof Error ? e.message : e}`,
      )
    }
  }
  const own = ownAddresses(opts.addresses, inThread === undefined)
  await clearSocketFiles(own)
  const servers = own.map((a) => open(a, {}, true))
  const admin = opts.admin
    ? open(
        { kind: 'tcp', host: opts.admin.host ?? opts.host, port: opts.admin.port },
        { admin: true },
        false,
      )
    : undefined
  await startOrClose(server, () => abort.abort()) // `onStart` (RFC 0031 §5), all listeners open
  const first = servers.find((ds) => ds.addr.port !== undefined)
  let removeSignals = (): void => {}
  const running: Running = {
    url: firstUrl(first, tls !== undefined),
    port: first?.addr.port ?? 0,
    addresses: opts.addresses.map((a) => boundText(servers[own.indexOf(a)], a)),
    ...(admin ? { admin: new URL(`http://localhost:${admin.addr.port ?? 0}/`) } : {}),
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          // Stops accepting and resolves when in-flight requests are done.
          await Promise.all([
            ...[...servers, ...(admin ? [admin] : [])].map((ds) => ds.shutdown()),
            others?.stop(),
          ])
        },
        () => abort.abort(),
      ),
  }
  const others =
    inThread === undefined && count > 1 && deno.mainModule
      ? threads(count, deno.mainModule, shutdownTimeout(opts), restartDelay(opts), relay)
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
