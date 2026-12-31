import './bun-responses.ts'
import cluster from 'node:cluster'
import { closeSync, existsSync, fstatSync, statSync } from 'node:fs'
import { fileAnswers } from '#config/at-once'
import { ALT_SVC_MAX_AGE } from '#config/defaults'
import {
  ACTED_HEADER,
  COUNTED_HEADER,
  DUORYN_LANE_SOCKET,
  PEER_HEADER,
} from '#config/defaults-duoryn'
import { type Maybe, thenOver } from '#config/maybe'
import { bodies } from '#router/codecs'
import { type Deployed, withDeployArgs } from '../args.ts'
import { outcomeApart } from '../aside.ts'
import type { Counts } from '../counts.ts'
import { watchBody } from '../failures.ts'
import { type FilePart, partOf } from '../files.ts'
import { serveJobsOnly } from '../jobs.ts'
import { type Address, addressText, certificateNames } from '../listen.ts'
import type { Memory } from '../profile.ts'
import { type Connection, type FyrqoServer, serverWith } from '../server.ts'
import {
  drainAndClose,
  isEventStream,
  onSignals,
  type Running,
  shutdownTimeout,
  startOrClose,
} from '../shutdown.ts'
import { type TlsMaterial, tlsNotes } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { isUpgraded, type SocketShim } from '../websocket.ts'
import { cpuClocks } from './allowance.ts'
import { asAside, serveAsideWorker } from './aside-worker.ts'
import { BunConnection, type BunListener, bunUpgrader } from './bun-connection.ts'
import { idleLimit, keepAliveSeconds } from './bun-idle.ts'
import type { BunServer } from './bun-reads.ts'
import { loadTls } from './certs.ts'
import { joinOthers, listening, plan, supervise } from './cluster.ts'
import { startNotes } from './connections.ts'
import { inspectorProfiler } from './inspector.ts'
import { Lanes } from './lanes.ts'
import { clearSocketFiles } from './listeners.ts'
import { processReading } from './memory.ts'
import { serveNode } from './node.ts'

/** Bun spreads the connections of a shared port (`reusePort`) over processes on Linux only. */
const noSharedPort =
  process.platform === 'linux'
    ? null
    : `Bun on ${process.platform} gives every connection to one of the processes sharing a port`

const cannotListen = (address: Address, e: unknown, option = ''): Error =>
  new Error(
    `[fyrqo] can't listen on ${addressText(address)}${option}: ${e instanceof Error ? e.message : e}`,
  )

/** The largest body that Bun takes unless it is told otherwise. */
const BUN_BODY_BYTES = 128 * 1024 * 1024

/** Where Linux gives an open file once more, whatever has its name by now. */
const OPEN_FILES = '/proc/self/fd'

/** A name by which Bun opens the very file that is open as `part.fd`. */
function nameOf({ fd, path }: FilePart): string | undefined {
  if (existsSync(OPEN_FILES)) return `${OPEN_FILES}/${fd}`
  // Elsewhere it is still the file's own, or the stream sends it.
  const now = statSync(path, { throwIfNoEntry: false })
  const open = fstatSync(fd)
  return now?.ino === open.ino && now.dev === open.dev ? path : undefined
}

/**
 * `response` with `Bun.file` in place of a file's stream: Bun sends that faster, and with its length. It does not close
 * a file that it gets open, so it opens this one again, as soon as it has the answer and before anything else runs.
 */
export function withBunFile(response: Response): Response {
  const part = partOf(response)
  const name = part && nameOf(part)
  if (!name) return response
  part.take()
  setImmediate(closeSync, part.fd)
  const { status, headers } = response
  return new Response(Bun.file(name).slice(part.start, part.end + 1), { status, headers })
}

export { bunUpgrader }

type BunWs = {
  data: unknown
  send(t: string): number | void
  getBufferedAmount?(): number
  close(c?: number, r?: string): void
}
const shimOf = (ws: BunWs): SocketShim | undefined =>
  (ws.data as { fyrqo?: SocketShim } | undefined)?.fyrqo

/** `websocket` handlers for `Bun.serve` that feed upgraded sockets to their shims. */
export const bunWebSocket = {
  open(ws: BunWs) {
    shimOf(ws)?.open(
      (t) => {
        if (ws.send(t) === 0) {
          shimOf(ws)?.ended()
          ws.close(1013)
        }
      },
      (c, r) => ws.close(c, r),
      () => ws.getBufferedAmount?.() ?? 0,
    )
  },
  message(ws: BunWs, message: string | Uint8Array) {
    shimOf(ws)?.message(typeof message === 'string' ? message : new TextDecoder().decode(message))
  },
  drain(ws: BunWs) {
    shimOf(ws)?.drain()
  },
  close(ws: BunWs) {
    shimOf(ws)?.ended()
  },
}

/** Bun's CPU profiler: `node:inspector`, which Bun implements over JavaScriptCore's sampling profiler. */
export const bunProfiler = inspectorProfiler

/** Bun: readings, and heap snapshots in V8's format (Chrome DevTools opens them). */
export const bunMemory: Memory = {
  read: processReading,
  snapshot: async () => Bun.generateHeapSnapshot('v8'),
}

/** What `Bun.serve` can't do that `opts` asks for, which Bun's `node:http2` and `node:net` can. */
function needsNodeApis(opts: Deployed): string | undefined {
  if (opts.tls?.clientCa) return 'client certificates (server.tls.clientCa)'
  if (opts.proxyProtocol) return 'PROXY protocol headers (server.proxyProtocol)'
  return undefined
}

/**
 * The event streams that are open. Bun counts the answers that still go out, these among them, and one of these may
 * never end. On a Unix socket Bun does not tell which are over, so none is known there.
 */
class EventStreams {
  private open = new Map<Request, BunServer>()
  /** How many there are at the next look for those that are over. */
  private next = 100
  add(request: Request, srv: BunServer): void {
    this.open.set(request, srv)
    if (this.open.size >= this.next) this.next = 2 * this.count() + 100
  }
  count(): number {
    for (const [request, srv] of this.open) if (!srv.requestIP(request)) this.open.delete(request)
    return this.open.size
  }
}

/** A request as the app sees it, and what its action came to when a server of ours in front has run that. */
function besideOutcome(request: Request): Pick<Connection, 'acted'> & { request: Request } {
  if (!request.headers.has(ACTED_HEADER)) return { request }
  request.headers.delete(ACTED_HEADER)
  return outcomeApart(request)
}

/** Answers a request from a server of ours in front, which says who asks. */
function answerBehind(
  server: FyrqoServer,
  request: Request,
  upgradeWebSocket?: Connection['upgradeWebSocket'],
  tcp = false,
): Maybe<Response> {
  const remoteAddress = request.headers.get(PEER_HEADER) || undefined
  request.headers.delete(PEER_HEADER)
  const counted = request.headers.get(COUNTED_HEADER)?.split(',').map(Number)
  if (counted) request.headers.delete(COUNTED_HEADER)
  const { request: seen, acted } = besideOutcome(request)
  return server.answer(seen, {
    remoteAddress,
    gone: remoteAddress === undefined && tcp,
    counted,
    upgradeWebSocket,
    ...(acted ? { acted } : {}),
  })
}

/** One `Bun.serve` per address, all answering with `server`; an address Bun can't open stops the start, named. */
function openAll(
  server: FyrqoServer,
  opts: Deployed,
  tls: TlsMaterial | undefined,
  worker: boolean,
  streams: EventStreams,
  behind: boolean,
): ReturnType<typeof Bun.serve>[] {
  const opened: ReturnType<typeof Bun.serve>[] = []
  const idle = keepAliveSeconds(opts.limits)
  if (opts.limits?.headersTimeout !== undefined)
    console.warn(
      '[fyrqo] Bun has no headersTimeout: keepAliveTimeout holds for the headers too. Set headersTimeout on a Node listener or at your reverse proxy.',
    )
  const open = (address: Address): ReturnType<typeof Bun.serve> => {
    const limit = idleLimit(opts.limits, address.kind === 'unix' ? 0 : idle, tls !== undefined)
    // Bun takes an idle timeout for TCP only; a Unix socket's peer is a local proxy that closes its own.
    const where =
      address.kind === 'unix'
        ? { unix: address.path }
        : {
            port: address.port,
            // Bun announces QUIC itself. A second Alt-Svc header would advertise the port twice.
            ...(tls?.http3 ? { http3: true, http2: true } : {}),
            hostname: address.host,
            ipv6Only: address.v6Only ?? false,
            idleTimeout: idle,
            // Workers share the port; Linux spreads the connections over them.
            ...(worker ? { reusePort: true } : {}),
          }
    const tcp = address.kind === 'tcp'
    let listener: BunListener | undefined
    /** What Bun gets of an answer: none for an upgrade, whose handshake it has answered. `size`: of the request's body. */
    const sent = (
      response: Response,
      request: Request,
      srv: BunServer,
      size: number,
      spared = false,
    ): Response | undefined => {
      if (isUpgraded(response)) return undefined
      if (!bodies.has(response) && isEventStream(response)) streams.add(request, srv)
      if (spared) limit.out(request, srv, fileAnswers.has(response))
      else limit.end(request, srv, size, fileAnswers.has(response))
      return withBunFile(response)
    }
    const sentLater = (
      answered: Promise<Response>,
      request: Request,
      srv: BunServer,
      size: number,
    ) =>
      answered.then(
        (response) => sent(response, request, srv, size),
        (e) => {
          limit.end(request, srv, size)
          throw e
        },
      )
    return Bun.serve({
      ...where,
      ...(tls ? { tls: { cert: tls.cert, key: tls.key } } : {}),
      // Not our own limit: Bun would answer with an empty 413 before our check, whose 413 says what the limit is.
      maxRequestBodySize: Math.max(BUN_BODY_BYTES, (opts.limits?.bodyBytes ?? 0) + 1),
      fetch(request, srv) {
        const spared = limit.spares(request)
        let size = spared ? 0 : limit.begin(request, srv)
        try {
          let answered: Maybe<Response>
          if (behind) {
            answered = answerBehind(server, request, bunUpgrader(srv, request), tcp)
          } else {
            listener ??= { srv, tcp, eager: false }
            const connection = new BunConnection(listener, request)
            answered = server.answer(request, connection)
            if (!(answered instanceof Promise)) connection.answered()
          }
          if (!(answered instanceof Promise)) return sent(answered, request, srv, size, spared)
          if (spared) size = limit.begin(request, srv)
          return sentLater(answered, request, srv, size)
        } catch (e) {
          limit.end(request, srv, size)
          throw e
        }
      },
      websocket: bunWebSocket,
    })
  }
  for (const address of opts.addresses) {
    try {
      opened.push(open(address))
    } catch (e) {
      for (const s of opened) void s.stop(true)
      throw cannotListen(address, e)
    }
  }
  return opened
}

/** The sockets on which a server in Duoryn hands requests over without waiting for them, each beside one for HTTP. */
async function openLanes(server: FyrqoServer, addresses: readonly Address[]): Promise<Lanes[]> {
  const own = addresses.flatMap((address) =>
    address.kind === 'unix' ? [{ ...address, path: address.path + DUORYN_LANE_SOCKET }] : [],
  )
  await clearSocketFiles(own)
  return own.map(({ path }) => new Lanes(path, (request) => answerBehind(server, request)))
}

/** The admin listener (`server.admin`): plain HTTP, the internal endpoints only. */
function openAdmin(
  server: FyrqoServer,
  admin: NonNullable<Deployed['admin']>,
  { host, limits }: Deployed,
  worker: boolean,
): ReturnType<typeof Bun.serve> {
  const address: Address = { kind: 'tcp', host: admin.host ?? host, port: admin.port }
  const idle = keepAliveSeconds(limits)
  const limit = idleLimit(limits, idle, false)
  try {
    return Bun.serve({
      port: address.port,
      hostname: address.host,
      ...(worker ? { reusePort: true } : {}),
      idleTimeout: idle,
      fetch(request, srv) {
        const size = limit.begin(request, srv)
        const connection = { remoteAddress: srv.requestIP(request)?.address, admin: true }
        return thenOver(
          () => server.answer(request, connection),
          () => limit.end(request, srv, size),
        )
      },
    })
  } catch (e) {
    throw cannotListen(address, e, ' (server.admin)')
  }
}

/**
 * Workers share their ports, and the system lets them share one with the workers of another server too: each would get
 * half of the visitors. So the supervisor asks for each port alone first. One that is taken stops the start.
 */
function refuseTaken({ addresses, admin, host }: Deployed): void {
  const ask = (address: Address, option?: string): void => {
    if (address.kind === 'unix') return
    try {
      const { port, host: hostname, v6Only: ipv6Only = false } = address
      void Bun.serve({ port, hostname, ipv6Only, fetch: () => Response.error() }).stop(true)
    } catch (e) {
      throw cannotListen(address, e, option)
    }
  }
  for (const address of addresses) ask(address)
  if (admin) ask({ kind: 'tcp', host: admin.host ?? host, port: admin.port }, ' (server.admin)')
}

/** Bun picks the `.env` files by `NODE_ENV`. Without one a server would run on development's values, and say nothing. */
function envFilesNote(): void {
  // Read by name: a bundler writes `process.env.NODE_ENV` as a constant.
  if (['NODE_ENV', 'BUN_ENV'].some((name) => process.env[name])) return
  const read = ['.env.development', '.env.development.local'].filter((file) => existsSync(file))
  if (read.length > 0)
    console.warn(
      `[fyrqo] NODE_ENV is not set, so Bun read ${read.join(' and ')}. Start the server with NODE_ENV=production to use production's .env files.`,
    )
}

/** Where a `Bun.serve` listens, as `listen` writes it. */
const boundText = (s: ReturnType<typeof Bun.serve>, address: Address): string =>
  address.kind === 'unix' ? addressText(address) : addressText({ ...address, port: s.port ?? 0 })

/**
 * Runs `app` with `Bun.serve`, one per listen address. With `workers` above 1 (on Linux), this process supervises
 * that many copies of itself sharing the port, and the `Running` it returns stops them all. Client certificates and
 * PROXY headers need sockets `Bun.serve` doesn't show: then Bun's `node:http2` and `node:net` serve (the Node host).
 */
export async function serveBun(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Promise<Running> {
  const opts = withDeployArgs(options, argv)
  if (!cluster.isWorker) envFilesNote()
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'bun', memory: bunMemory })
  const needs = needsNodeApis(opts)
  if (needs) {
    if (!cluster.isWorker)
      console.warn(`[fyrqo] Bun.serve can't read ${needs}: Bun's node:http2 and node:net serve`)
    return serveNode(app, options, argv)
  }
  return serveOn(app, opts)
}

/**
 * Serves on the addresses of `opts` with `Bun.serve`. `front`: a server of ours in front has the connections of the
 * visitors, says who asks, and has counted this.
 */
export async function serveOn(
  app: AppLike,
  opts: Deployed,
  front?: () => Counts,
): Promise<Running> {
  const behind = front !== undefined
  // Each Bun process binds a Unix socket's path itself, so a second would take it from the first.
  const unix = opts.addresses.some((a) => a.kind === 'unix')
  // QUIC connection IDs need a stable owner even if the client's source address changes.
  const role = plan(
    opts,
    unix
      ? 'Bun binds a Unix socket in one process only'
      : opts.tls?.http3
        ? 'Bun HTTP/3 uses a single UDP listener per port'
        : noSharedPort,
  )
  const worker = role.role === 'worker'
  if (!worker) startNotes(opts)
  // Made (or read) before any worker starts, so they all find the same self-signed certificate.
  const tls = opts.tls
    ? await loadTls(opts.tls, certificateNames(opts.addresses), opts.env)
    : undefined
  if (tls && !worker) {
    const quic = tls.http3 && opts.addresses.some((a) => a.kind === 'tcp')
    tlsNotes(tls, 'Bun', { http2: quic, http3: quic, reload: false, clientCert: false })
    if (quic && unix) console.warn('[fyrqo] HTTP/3 runs only on TCP addresses with a UDP port')
    const age = opts.tls?.altSvcMaxAge
    if (quic && age !== undefined && age !== ALT_SVC_MAX_AGE)
      console.warn(`[fyrqo] Bun controls Alt-Svc and ignores server.tls.altSvcMaxAge (${age})`)
  }
  await clearSocketFiles(opts.addresses)
  if (role.role === 'primary') {
    refuseTaken(opts)
    const { running, ready } = supervise(role.count, opts)
    // A worker that can't start is said, and stops the supervisor.
    ready.catch(() => {})
    return running
  }
  const others = await joinOthers(app)
  const aside = asAside(opts, role.cores)
  if (aside) return serveAsideWorker(app, aside, { host: 'bun', memory: bunMemory, watchBody })
  const server = serverWith(app, opts, {
    host: 'bun',
    // Older ones take the first of the lines for the address. HTTP/3 comes another way.
    oneHost: Bun.semver.satisfies(Bun.version, '>=1.5.0') && !tls?.http3,
    memory: bunMemory,
    watchBody,
    profiler: import.meta.fyrqoHostProfile !== false ? bunProfiler : undefined,
    cpu: cpuClocks(opts, role.cores, others && { count: role.count, used: others.used }, behind),
    worker: others,
    asides: others?.asides,
    front,
  })
  const streams = new EventStreams()
  const servers = openAll(server, opts, tls, worker, streams, behind)
  const lanes = behind ? await openLanes(server, opts.addresses) : []
  const admin = opts.admin ? openAdmin(server, opts.admin, opts, worker) : undefined
  const listeners = [...servers, ...(admin ? [admin] : [])]
  // `onStart` (RFC 0031 §5) once every listener is open; a throw closes them and stops the start.
  await startOrClose(server, opts, () => {
    for (const s of [...listeners, ...lanes]) void s.stop(true)
  })
  const tcp = servers.find((s) => s.port !== undefined)
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL((tcp ?? servers[0])?.url.href ?? 'http://localhost/'),
    port: tcp?.port ?? 0,
    addresses: servers.map((s, i) => {
      const address = opts.addresses[i]
      return address ? boundText(s, address) : ''
    }),
    ...(admin ? { admin: new URL(admin.url.href) } : {}),
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          // Graceful: no new connections; resolves when open responses are done.
          await Promise.all(listeners.map((s) => s.stop(false)))
        },
        () => {
          for (const s of [...listeners, ...lanes]) void s.stop(true)
        },
        () =>
          [...listeners.map((s) => s.pendingRequests), ...lanes.map((lane) => lane.pending)].reduce(
            (sum, count) => sum + count,
            -streams.count(),
          ),
      ),
  }
  removeSignals = onSignals(opts, running.stop, { server })
  listening()
  return running
}
