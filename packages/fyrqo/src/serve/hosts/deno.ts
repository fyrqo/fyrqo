import { DENO_DRAIN_INTERVAL, LISTEN_BACKLOG } from '#config/defaults-hosts'
import { hasMethods, isRecord } from '#config/guards'
import { BROKEN_ANSWER } from '#config/log'
import { noteResponses } from '#config/made'
import { type Deployed, withDeployArgs } from '../args.ts'
import { hearFailures, watchBody } from '../failures.ts'
import { serveJobsOnly } from '../jobs.ts'
import { type Address, addressText, certificateNames } from '../listen.ts'
import type { CpuClocks } from '../load.ts'
import { keepLogging } from '../log.ts'
import { validHost } from '../proxy.ts'
import { workerLine, workerRelay } from '../relay.ts'
import { type Connection, serverWith } from '../server.ts'
import {
  Answers,
  drainAndClose,
  isEventStream,
  onSignals,
  type Running,
  shutdownTimeout,
  startOrClose,
} from '../shutdown.ts'
import { tlsNotes } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { SocketShim } from '../websocket.ts'
import {
  type Machine,
  mayHandOn,
  perProcessWarning,
  restartDelay,
  workerCount,
} from '../workers.ts'
import { availableCpu, cpuClocks } from './allowance.ts'
import { asideMessage, KnownAsides } from './aside.ts'
import { serveAside } from './aside-server.ts'
import { Beside } from './aside-supervisor.ts'
import { loadTls } from './certs.ts'
import { startNotes } from './connections.ts'
import { useDenoContext } from './deno-context.ts'
import { inspectorProfiler } from './inspector.ts'
import { plainPairs, takeHeaders } from './late-headers.ts'
import { clearSocketFiles } from './listeners.ts'
import { hostResponse, textResponse } from './text-response.ts'

// Before the app's modules load: a class of theirs may extend `Response`, and they make their storages.
noteResponses({ ofText: textResponse })
takeHeaders()
useDenoContext()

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
      tcpBacklog?: number
      /** A Unix socket's path, in place of `port` and `hostname`. */
      path?: string
      signal?: AbortSignal
      onListen?: () => void
      /** Called for a handler that throws, and for the body of an answer that breaks half-way. */
      onError?: (error: unknown) => Response
      reusePort?: boolean
      cert?: string
      key?: string
    },
    handler: (
      request: Request,
      info: { remoteAddr: { hostname: string }; completed?: Promise<void> },
    ) => Promise<Response>,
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

/** A worker thread of this server is named `fyrqo-worker:<count>:<number>`. The main thread is number 1. */
const WORKER_NAME = 'fyrqo-worker:'
const STOP = 'fyrqo:stop'
const STOPPED = 'fyrqo:stopped'
/** What a thread says that has ended by itself, after an error that nobody caught. */
const FAILED = 'fyrqo:failed'

/**
 * The count and its own number, in a worker thread this server started; `undefined` in the main thread. `aside`: the
 * socket of one beside the workers.
 */
function thread(): { count: number; id: number; aside: string | undefined } | undefined {
  const name: unknown = Reflect.get(globalThis, 'name')
  if (typeof name !== 'string' || !name.startsWith(WORKER_NAME)) return undefined
  const [count, id, ...aside] = name.slice(WORKER_NAME.length).split(':')
  return { count: Number(count) || 1, id: Number(id) || 1, aside: aside.join(':') || undefined }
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

/** A thread, as the main one writes to it. */
type Peer = Pick<Worker, 'postMessage'>

/**
 * Gives the app of this thread its line to the other threads, before anybody can ask it something, and returns the
 * server's own. The main thread is one of them, and passes on what any of them tells: it has the `relay`.
 */
async function joinThreads(app: AppLike, id: number, others?: Others) {
  const send = (m: unknown): void => (others ? others.heard(main, m) : scope('postMessage', m))
  const line = workerLine(send)
  const asides = new KnownAsides(() => send({ fyrqo: 'aside' }))
  const receive = (m: unknown): void => {
    const said = asideMessage(m)
    if (said?.fyrqo === 'asides') asides.are(said.paths, id)
    else line.receive(m)
  }
  const main: Peer = { postMessage: receive }
  if (!others)
    globalThis.addEventListener('message', (e) => {
      if (e instanceof MessageEvent) receive(e.data)
    })
  await app.workers?.(line)
  return { ...line, id, asides }
}

/** The main thread's end of the lines to all threads: what the workers tell each other, and those beside them. */
class Others {
  readonly relay = workerRelay<Peer>((peer, m) => peer.postMessage(m))
  readonly beside: Beside<Peer> | undefined
  /** The threads that answer visitors, this one too. */
  readonly workers = new Set<Peer>()
  /** Starts a thread that listens at a socket. */
  start: (path: string) => void = () => {}

  constructor(opts: Deployed, count: number) {
    if (mayHandOn(opts))
      this.beside = new Beside<Peer>(
        count,
        (path) => this.start(path),
        (peer, m) => peer.postMessage(m),
      )
  }

  heard(from: Peer, message: unknown): void {
    if (!this.beside?.own.has(from)) this.workers.add(from)
    if (!this.beside?.heard(from, message, this.workers)) this.relay.receive(from, message)
  }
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
  others: Others,
): { stop(): Promise<void> } {
  let stopping = false
  const live = new Set<Worker>()
  let started = 1
  const { relay, beside } = others
  const start = (aside?: string): void => {
    if (stopping) return
    const name = `${WORKER_NAME}${count}:${++started}${aside ? `:${aside}` : ''}`
    const worker = new Worker(main, { type: 'module', name })
    live.add(worker)
    if (aside) beside?.own.add(worker)
    else beside?.greet(worker)
    const failed = (how: string | number = 'an error'): void => {
      live.delete(worker)
      others.workers.delete(worker)
      relay.gone(worker)
      worker.terminate()
      if (beside?.ended(worker, stopping ? undefined : 'a thread', how) || stopping) return
      console.error('[fyrqo] a worker thread failed: starting another')
      setTimeout(start, delay)
    }
    worker.addEventListener('message', (e) => {
      if (e.data === FAILED) failed()
      // One beside the workers ends by itself, for want of work.
      else if (e.data === STOPPED) {
        if (!stopping) failed(0)
      } else others.heard(worker, e.data)
    })
    worker.addEventListener('error', (e) => {
      e.preventDefault()
      failed()
    })
  }
  others.start = start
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
        if (e.data === STOPPED || e.data === FAILED) done()
      })
      worker.postMessage(STOP)
    })
  return {
    stop: async () => {
      stopping = true
      await Promise.all([...live].map(ended))
      beside?.done()
    },
  }
}

/**
 * `response` as `Deno.serve` may have it. Over HTTP/2 it sends the body of an answer to `HEAD`, which ends the client's
 * whole session. The app's answers have none, but the server's own do (a health check, a handler that threw). And it
 * looks inside of an answer, so it gets one of its own.
 */
function forDeno(request: Request, response: Response): Response {
  if (request.method !== 'HEAD' || !response.body) return hostResponse(response)
  void response.body.cancel().catch(() => {})
  return new Response(null, response)
}

const plainText = (text: string, status: number): Response =>
  new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })

/** A character that `Headers` takes and HTTP does not: a control character other than the tab. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it looks for
const UNSENDABLE = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/

/**
 * `response`, or a 500 for one with a header value that no HTTP message can hold, as on Node and the Rust server.
 */
function sendable(response: Response, log: (error: unknown, what: string) => void): Response {
  // These were looked at when they were set.
  if (plainPairs(response.headers)) return response
  for (const [name, value] of response.headers) {
    if (!UNSENDABLE.test(value)) continue
    log(new TypeError(`Invalid character in header content ["${name}"]`), 'a request failed')
    void response.body?.cancel().catch(() => {})
    return plainText('Internal Server Error', 500)
  }
  return response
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

/** A thread stops when the main one asks, and (`failures`) when an error that nobody caught leaves it half done. */
function stopWithMain(
  server: ReturnType<typeof serverWith>,
  stop: () => Promise<void>,
  failures: boolean,
): void {
  const end = async (said: string): Promise<void> => {
    await stop()
    scope('postMessage', said)
    scope('close')
  }
  globalThis.addEventListener('message', (e) => {
    if (e instanceof MessageEvent && e.data === STOP) void end(STOPPED)
  })
  if (failures) hearFailures({ server, end: () => end(FAILED) })
}

/** An event stream that `cut` ends: once `shutdown()` was called, Deno itself ends no answer any more. */
function endedBy(response: Response, cut: AbortSignal): Response {
  if (!response.body) return response
  return new Response(response.body.pipeThrough(new TransformStream(), { signal: cut }), response)
}

/**
 * What `Deno.serve` calls: the server's `fetch`, with the connection's facts and Deno's WebSocket upgrade. `cut` ends
 * the event streams.
 */
function denoHandler(
  server: ReturnType<typeof serverWith>,
  deno: DenoLike,
  answers: Answers,
  cut: AbortSignal,
) {
  return (extra: Partial<Connection>, socket: Address) =>
    async (
      request: Request,
      info: { remoteAddr: { hostname?: string }; completed?: Promise<void> },
    ): Promise<Response> => {
      // Deno joins `Host` and the target to one address, whatever `Host` holds. HTTP/2 has none.
      const host = request.headers.get('host')
      if (host !== null && !validHost(host))
        return forDeno(request, plainText('Bad Request: invalid Host header', 400))
      const sent = answers.begin()
      // What Deno says of a client that has reset its connection.
      const gone = info.remoteAddr.hostname === '0.0.0.0'
      try {
        const answer = await server.fetch(request, {
          remoteAddress: gone ? undefined : visitor(info.remoteAddr.hostname, socket),
          gone,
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
        const response = sendable(answer, server.log)
        const events = isEventStream(response)
        // An older Deno does not say when an answer is out.
        if (info.completed && !events) void info.completed.then(sent, sent)
        else sent()
        return events ? endedBy(response, cut) : forDeno(request, response)
      } catch (e) {
        sent()
        throw e
      }
    }
}

/** A thread beside the workers (RFC 0052): it answers what they hand on, until nobody has asked for a while. */
async function serveAsideThread(
  app: AppLike,
  opts: Deployed,
  path: string,
  cores: number,
  deno: DenoLike,
): Promise<Running> {
  const { running, server } = await serveAside(
    app,
    opts,
    path,
    { host: 'deno', memory: { read: () => deno.memoryUsage() }, watchBody, cores },
    (m) => scope('postMessage', m),
    () => void running.stop().finally(() => scope('postMessage', STOPPED)),
  )
  stopWithMain(server, running.stop, opts.shutdown?.signals !== false)
  return running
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

/** The clocks of a server whose workers, and those beside them, are threads of this process. */
function clocksOf(
  options: ServeOptions,
  cores: number,
  line: Awaited<ReturnType<typeof joinThreads>> | undefined,
): CpuClocks | undefined {
  const clocks = cpuClocks(options, cores)
  if (!clocks || !line) return clocks
  return { ...clocks, threads: { apart: () => line.asides.any, used: line.used } }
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
  const inThread = thread()
  const cores = availableCpu(Math.max(1, navigator.hardwareConcurrency || 1))
  const count = inThread?.count ?? mainThreadCount(opts, deno, cores)
  // Deno has no heap snapshot API for a running program: readings only. CPU profiles come from its `node:inspector`
  // where that has a session; where not, the endpoint answers 501 with Deno's reason. The threads share one process:
  // its CPU time is measured against every core, and that of each thread against one.
  const others = inThread || count < 2 ? undefined : new Others(opts, count)
  const line = count > 1 ? await joinThreads(app, inThread?.id ?? 1, others) : undefined
  if (inThread?.aside) return serveAsideThread(app, opts, inThread.aside, cores / count, deno)
  const server = serverWith(app, opts, {
    host: 'deno',
    memory: { read: () => deno.memoryUsage() },
    profiler: import.meta.fyrqoHostProfile !== false ? inspectorProfiler : undefined,
    cpu: clocksOf(opts, cores, line),
    worker: line,
    asides: line?.asides,
  })
  if (inThread === undefined) startNotes(opts)
  const tls = opts.tls
    ? await loadTls(opts.tls, certificateNames(opts.addresses), opts.env)
    : undefined
  // `Deno.serve` has no option to ask for a client certificate: `require` stops here, `request` is said.
  if (tls && inThread === undefined)
    tlsNotes(tls, 'Deno', { http2: true, reload: false, clientCert: false })
  const abort = new AbortController()
  const answers = new Answers()
  const cut = new AbortController()
  const handler = denoHandler(server, deno, answers, cut.signal)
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
            : { port: address.port, hostname: address.host, tcpBacklog: LISTEN_BACKLOG }),
          signal: abort.signal,
          onListen: () => {},
          // The app's own errors are answers before they come here: this is a body, whose status has gone out.
          onError: (e) => {
            if (!server.failed(e, 'stream', BROKEN_ANSWER)) server.log(e, BROKEN_ANSWER)
            return hostResponse(new Response('Internal Server Error', { status: 500 }))
          },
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
  // `onStart` (RFC 0031 §5), all listeners open. The main thread hears the signals.
  await startOrClose(server, inThread ? undefined : opts, () => abort.abort())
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
            threadsBeside?.stop(),
          ])
        },
        // Not `abort`: after `shutdown()` that is an error nobody can catch. What else is open ends with the process.
        () => cut.abort(),
        () => answers.count,
      ),
  }
  const threadsBeside =
    others && deno.mainModule
      ? threads(count, deno.mainModule, shutdownTimeout(opts), restartDelay(opts), others)
      : null
  if (inThread === undefined) removeSignals = onSignals(opts, running.stop, { server })
  else stopWithMain(server, running.stop, opts.shutdown?.signals !== false)
  return running
}
