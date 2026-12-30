import { readFileSync, statSync } from 'node:fs'
import { type IncomingHttpHeaders, type OutgoingHttpHeaders, STATUS_CODES } from 'node:http'
import { constants } from 'node:http2'
import type { Socket } from 'node:net'
import type { Duplex, Readable, Writable } from 'node:stream'
import { getHeapSnapshot } from 'node:v8'
import { isPlain } from '#config/address'
import {
  HEADERS_TIMEOUT,
  KEEP_ALIVE_TIMEOUT,
  KEEP_ALIVE_TIMEOUT_LIMITED,
  REALTIME_MAX_MESSAGE_BYTES,
  REQUEST_TIMEOUT,
} from '#config/defaults'
import { isForbiddenMethod } from '#config/http'
import { logError } from '#config/log'
import { madeOf, noteResponses } from '#config/made'
import { type Deployed, withDeployArgs } from '../args.ts'
import { endSocket } from '../end-socket.ts'
import { watchBody } from '../failures.ts'
import { serveJobsOnly } from '../jobs.ts'
import { type Address, certificateNames } from '../listen.ts'
import { keepLogging } from '../log.ts'
import type { Memory } from '../profile.ts'
import { validHost } from '../proxy.ts'
import { type Connection, type FyrqoServer, serverWith } from '../server.ts'
import {
  Answers,
  drainAndClose,
  isEventStream,
  onSignals,
  type Running,
  shutdownTimeout,
  startOrClose,
} from '../shutdown.ts'
import { type TlsMaterial, tlsNotes, watchCertificate } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { acceptKey, nodeWebSocket, upgradedResponse } from '../websocket.ts'
import { cpuClocks } from './allowance.ts'
import { asAside, serveAsideWorker } from './aside-worker.ts'
import { loadTls } from './certs.ts'
import { joinOthers, listening, plan, supervise } from './cluster.ts'
import { type ConnectionLimit, connectionLimit, startNotes } from './connections.ts'
import { inspectorProfiler } from './inspector.ts'
import { plainPairs } from './late-headers.ts'
import { lateRequest, takeLate } from './late-request.ts'
import {
  adminFront,
  adminUrl,
  boundText,
  clearSocketFiles,
  closeAdmin,
  closeFront,
  connectionOf,
  destroyFront,
  type Front,
  limitSession,
  makeFront,
  openFront,
  refuseTaken,
} from './listeners.ts'
import { processReading } from './memory.ts'
import { type RequestBody, requestBody } from './request-body.ts'
import { textResponse, untouchedText } from './text-response.ts'

/** A request from `node:http`, or from `node:http2` (HTTP/2, or HTTP/1.1 on a TLS server that offers both). */
export type NodeRequest = Readable & {
  headers: IncomingHttpHeaders
  rawHeaders: string[]
  url?: string | undefined
  method?: string | undefined
  httpVersion: string
  /** The whole request has arrived. */
  complete: boolean
  /** The client broke the request off. */
  aborted?: boolean
  socket: Socket
  /** HTTP/2: the stream, and the session it belongs to (one per connection). */
  stream?:
    | {
        session?: object | undefined
        /** `localClose`: 1 once the whole answer has gone out. */
        state: { localClose?: number | undefined }
        close(code?: number): void
      }
    | undefined
}

/** What an answer goes out on: the connection, or an HTTP/2 stream. Its timer starts again with what goes out. */
interface Line {
  setTimeout(ms: number, late?: () => void): unknown
  off(event: 'timeout', late: () => void): unknown
}

/** Its response: the methods both `node:http` and `node:http2` have. */
export type NodeResponse = Writable & {
  readonly headersSent: boolean
  /** HTTP/1.1: the connection, until the answer is out. */
  readonly socket?: Line | null
  /** HTTP/2: what the answer is written to. */
  stream?: Line & {
    readonly closed: boolean
    readonly destroyed: boolean
    close(code: number): void
    respond(headers: OutgoingHttpHeaders, options: { endStream: boolean }): void
  }
  addTrailers?(headers: OutgoingHttpHeaders): void
  setHeader(name: string, value: string): unknown
  writeHead(status: number, message: string | undefined, headers: OutgoingHttpHeaders): unknown
}

/**
 * Bytes that go into an HTTP/2 stream at once. Node counts what waits there against the 10 MB of its connection, and
 * refuses every other request of a connection that is over them.
 */
const PIECE = 64 * 1024

// Before the app's modules load: one of their classes may extend `Response` or `Request`.
noteResponses({ ofText: textResponse })
takeLate()

/** Headers that only HTTP/1.1 has; on an HTTP/2 stream Node refuses them. */
const HTTP1_ONLY = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
])

const isSecure = (req: NodeRequest): boolean =>
  (req.socket as { encrypted?: boolean }).encrypted === true

/**
 * The request's address: the scheme and `Host`, then the path and query of the request target, set
 * one by one so the target can never name another host (`//evil.example/a` is a path). `null`
 * when `Host` is not a host.
 */
function requestHref(req: NodeRequest): string | null {
  // HTTP/2 names the host in `:authority`; HTTP/1.1 in `Host`.
  const authority = req.headers[':authority']
  const host = req.headers.host ?? (typeof authority === 'string' ? authority : 'localhost')
  if (!validHost(host) || severalHosts(req)) return null
  const origin = `${isSecure(req) ? 'https' : 'http'}://${host}`
  // A target has no fragment; the absolute form (RFC 9112 §3.2.2) only lends its path and query;
  // `*` (OPTIONS) is `/`.
  let target = (req.url ?? '/').split('#')[0] as string
  // A plain one stands behind its origin as it is.
  if (target.startsWith('/') && isPlain(origin + target)) return origin + target
  const url = new URL(`${origin}/`)
  if (!target.startsWith('/')) target = URL.canParse(target) ? pathOf(new URL(target)) : '/'
  const q = target.indexOf('?')
  url.pathname = q < 0 ? target : target.slice(0, q)
  url.search = q < 0 ? '' : target.slice(q)
  return url.href
}

const pathOf = (u: URL): string => u.pathname + u.search

/** Two lines of `Host` (RFC 9112 §3.2), of which Node takes the first. */
function severalHosts({ rawHeaders }: NodeRequest): boolean {
  let lines = 0
  for (let i = 0; i < rawHeaders.length; i += 2)
    if (rawHeaders[i]?.length === 4 && rawHeaders[i]?.toLowerCase() === 'host') lines++
  return lines > 1
}

/** A Node request → WinterTC `Request`, aborted when the client goes away. `null`: a bad `Host`. */
export function toRequest(
  req: NodeRequest,
  res: NodeResponse,
): { request: Request; body: RequestBody | undefined } | null {
  const url = requestHref(req)
  if (url === null) return null
  const visitor = new AbortController()
  const left = (): void => visitor.abort()
  // HTTP/2 finishes the answer of a request that the client broke off, before `close`.
  req.once('aborted', left)
  res.once('close', () => {
    if (!res.writableFinished) left()
  })
  const method = req.method ?? 'GET'
  const body = method !== 'GET' && method !== 'HEAD' ? requestBody(req, visitor) : undefined
  const request = lateRequest(url, {
    method,
    headers: () => headersOf(req),
    header: (name) => headerOf(req, name),
    body,
    visitor,
  })
  return { request, body }
}

/** The request's headers; HTTP/2's pseudo-headers (`:path`, `:authority`…) are in the URL already. */
function headersOf(req: NodeRequest): Headers {
  const headers = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i] as string
    if (!name.startsWith(':')) headers.append(name, req.rawHeaders[i + 1] as string)
  }
  return headers
}

/** The one line of a header, `null` without one. Several are put together by `Headers`: `undefined`. */
function headerOf({ rawHeaders }: NodeRequest, name: string): string | null | undefined {
  let value: string | null = null
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const line = rawHeaders[i]
    if (line?.length !== name.length || (line !== name && line.toLowerCase() !== name)) continue
    if (value !== null) return undefined
    value = rawHeaders[i + 1] ?? null
  }
  return value
}

/** Whether nothing goes out any more. Over HTTP/2 only the stream tells. */
const over = (res: NodeResponse): boolean => (res.stream ?? res).destroyed

/**
 * Waits until the client has taken what was written. One that takes nothing for `limit` milliseconds (0: no limit)
 * loses its connection, over HTTP/2 the stream.
 */
function taken(res: NodeResponse, limit: number): Promise<void> {
  return new Promise((resolve) => {
    // `close` may have fired already: waiting for it then would hold the body forever.
    if (over(res)) return resolve()
    const line = res.stream ?? res.socket
    const stuck = (): void => {
      if (res.stream) res.stream.close(constants.NGHTTP2_CANCEL)
      else res.destroy()
    }
    const proceed = (): void => {
      res.off('drain', proceed)
      res.off('close', proceed)
      line?.off('timeout', stuck)
      // The timer of an HTTP/2 stream is also that of its request's body. After the answer Node times the connection.
      if (!res.stream && !res.writableFinished) line?.setTimeout(0)
      resolve()
    }
    res.once('drain', proceed).once('close', proceed)
    if (limit > 0) line?.setTimeout(limit, stuck)
  })
}

/**
 * Writes a part of a body, and waits until the client has taken it. In pieces on Bun too: its `node:http` counts the
 * time limit from the last write, where Node counts from the last byte, so one large write would end a slow download.
 */
async function writePiece(res: NodeResponse, value: Uint8Array, limit: number): Promise<void> {
  const piece = res.stream || 'Bun' in globalThis ? PIECE : value.length
  for (let at = 0; at < value.length && !over(res); at += piece)
    if (!res.write(value.subarray(at, at + piece))) await taken(res, limit)
}

/** The body of an answer that was made of a text or of bytes, which goes out without a stream. */
function wholeOf(response: Response): string | undefined | Promise<Uint8Array> {
  const text = untouchedText(response)
  if (text !== undefined) return text
  const of = madeOf(response)
  // A file goes in pieces: it may be large. A body that was read or taken has to fail as any other.
  if (!of || of instanceof Blob || !response.body || response.bodyUsed || response.body.locked)
    return undefined
  return typeof of === 'string' ? of : response.arrayBuffer().then((data) => new Uint8Array(data))
}

/** Writes a WinterTC `Response` to Node, streaming with backpressure; stops if the client leaves or stops reading. */
export async function writeResponse(
  response: Response,
  res: NodeResponse,
  head: boolean,
  limit = REQUEST_TIMEOUT,
): Promise<void> {
  const { stream: http2 } = res
  const out: Record<string, string | string[]> = {}
  const { headers } = response
  const add = (v: string, k: string): void => {
    if (k !== 'set-cookie' && !(http2 && HTTP1_ONLY.has(k))) out[k] = v
  }
  const pairs = plainPairs(headers)
  if (pairs) for (const [k, v] of pairs) add(v, k)
  else headers.forEach(add)
  const cookies = pairs ? [] : headers.getSetCookie()
  if (cookies.length) out['set-cookie'] = cookies
  // gRPC terminates a body with status trailers. Errors with no DATA are trailers-only HEADERS.
  const trailers: OutgoingHttpHeaders = {}
  if (
    http2 &&
    !head &&
    res.addTrailers &&
    out['content-type'] === 'application/grpc' &&
    response.body
  ) {
    for (const key of ['grpc-status', 'grpc-message', 'grpc-status-details-bin']) {
      const value = out[key]
      if (value !== undefined) {
        trailers[key] = value
        Reflect.deleteProperty(out, key)
      }
    }
  }
  const whole = wholeOf(response)
  if (http2 && whole === undefined && !response.body) {
    // The headers end the answer themselves: gRPC reads the status of a failed call from such headers only.
    if (!http2.closed && !http2.destroyed)
      http2.respond({ ...out, ':status': response.status }, { endStream: true })
    return
  }
  const sent = whole instanceof Promise ? await whole : whole
  if (sent !== undefined) out['content-length'] ??= String(Buffer.byteLength(sent))
  res.writeHead(response.status, response.statusText || undefined, out)
  if (trailers['grpc-status'] !== undefined) res.addTrailers?.(trailers)
  if (head) {
    res.end()
    if (untouchedText(response) === undefined) await response.body?.cancel().catch(() => {})
    return
  }
  if (sent !== undefined) {
    // A small one goes out with its headers, in one piece.
    if (sent.length <= PIECE) res.end(sent)
    else {
      await writePiece(res, typeof sent === 'string' ? Buffer.from(sent) : sent, limit)
      if (!over(res)) res.end()
    }
    if (res.writableLength > 0) void taken(res, limit)
    return
  }
  const { body } = response
  if (!body) {
    res.end()
    return
  }
  // Each chunk goes out as soon as it exists (streamed pages, SSE).
  if ('flushHeaders' in res && typeof res.flushHeaders === 'function') res.flushHeaders()
  const reader = body.getReader()
  // A client that leaves while the loop waits for the next chunk cancels the body there and then, so the render
  // and its compressor (native memory, outside the heap) end now, not when a chunk that has nowhere to go arrives.
  const gone = (): void => void reader.cancel().catch(() => {})
  res.once('close', gone)
  try {
    for (;;) {
      if (over(res)) break
      const { done, value } = await reader.read()
      if (done || over(res)) break
      await writePiece(res, value, limit)
    }
    if (over(res)) await reader.cancel()
    else {
      res.end()
      // Its last bytes, too few for `write` to say so.
      if (res.writableLength > 0) void taken(res, limit)
    }
  } catch (e) {
    res.destroy(e as Error)
  } finally {
    res.off('close', gone)
  }
}

/** A request's connection as the server sees it: the socket's peer, by default. */
type ConnectionOf = (req: NodeRequest) => Connection | Promise<Connection>
const plainConnection: ConnectionOf = connectionOf()

export function nodeListener(
  server: FyrqoServer,
  connection: ConnectionOf = plainConnection,
  answers = new Answers(),
  limit?: number,
): (req: NodeRequest, res: NodeResponse) => void {
  return (req, res) => {
    // The connection has ended with an earlier answer. On HTTP/2 this would be the stream, which Node itself ends for a
    // `HEAD`.
    if (!req.stream && req.socket.writable === false) return
    void (async () => {
      let body: RequestBody | undefined
      let status = 500
      const sent = answers.begin()
      try {
        if (isForbiddenMethod(req.method ?? 'GET')) {
          res.writeHead(405, undefined, { 'content-length': '0' })
          res.end()
          return
        }
        const made = toRequest(req, res)
        if (!made) {
          res.writeHead(400, undefined, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Bad Request: invalid Host header')
          return
        }
        body = made.body
        const facts = connection(req)
        const response = await server.fetch(
          made.request,
          facts instanceof Promise ? await facts : facts,
        )
        status = response.status
        if (isEventStream(response)) sent()
        if (body?.tooLong()) res.setHeader('connection', 'close')
        await writeResponse(response, res, req.method === 'HEAD', limit)
      } catch (e) {
        logError(null, 'a request failed', e)
        if (!res.headersSent)
          res.writeHead(500, undefined, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Internal Server Error')
      }
      sent()
      body?.answered(status)
    })()
  }
}

/**
 * A server may ignore an `Upgrade` (RFC 9110 §7.8), and Node does since 22.21 and 24.9 (`shouldUpgradeCallback`).
 * Before, it stops at the headers and hands the connection over: the request goes back to the server without the
 * header, with what came behind it.
 */
export function withoutUpgrade(server: Front['http'], req: NodeRequest, rest: Buffer): void {
  const { socket } = req
  let text = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i] ?? ''
    let value = req.rawHeaders[i + 1] ?? ''
    if (/^(?:upgrade|http2-settings)$/i.test(name)) continue
    if (/^connection$/i.test(name)) {
      const kept = value.split(',').filter((v) => !/^(?:upgrade|http2-settings)$/i.test(v.trim()))
      if (kept.length === 0) continue
      value = kept.join(',')
    }
    text += `${name}: ${value}\r\n`
  }
  socket.unshift(Buffer.concat([Buffer.from(`${text}\r\n`, 'latin1'), rest]))
  server.emit(isSecure(req) ? 'secureConnection' : 'connection', socket)
}

/**
 * Tells when the client ends `socket` while nobody reads from it: what it sends meanwhile stays for who reads next.
 * Returns what ends the watch.
 */
function whenLeft(socket: Socket, left: () => void): () => void {
  // At the end of what has come, `read(0)` gives the `end` event.
  const look = (): void => void socket.read(0)
  socket.on('readable', look).once('end', left).once('close', left)
  return () => void socket.off('readable', look).off('end', left).off('close', left)
}

/** `upgrade` events: the app decides; a 101 from `upgradeWebSocket` completes the handshake. */
export function nodeUpgradeListener(
  server: FyrqoServer,
  maxBytes: number,
  connection: ConnectionOf = plainConnection,
): (req: NodeRequest, socket: Duplex, head: Buffer) => void {
  return (req, _, head) => {
    const { socket } = req
    socket.on('error', () => socket.destroy())
    /** Answers over the raw socket, and closes it. */
    const refuse = (answer: string | Buffer): void => {
      socket.write(answer)
      endSocket(socket)
    }
    void (async () => {
      const url = requestHref(req)
      const headers = headersOf(req)
      const key = headers.get('sec-websocket-key')
      if (
        !url ||
        req.method !== 'GET' ||
        headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
        !key ||
        !/^[A-Za-z0-9+/]{21}[AQgw]==$/.test(key)
      ) {
        refuse('HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n')
        return
      }
      if (headers.get('sec-websocket-version') !== '13') {
        refuse(
          'HTTP/1.1 426 Upgrade Required\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\ncontent-length: 0\r\nconnection: close\r\n\r\n',
        )
        return
      }
      const visitor = new AbortController()
      const here = whenLeft(socket, () => visitor.abort())
      const request = new Request(url, {
        method: req.method ?? 'GET',
        headers,
        signal: visitor.signal,
      })
      let upgraded = false
      const facts = connection(req)
      const response = await server.fetch(request, {
        ...(facts instanceof Promise ? await facts : facts),
        upgradeWebSocket: (_request, options) => {
          if (socket.destroyed || !socket.writable || visitor.signal.aborted)
            throw new Error('Connection closed during upgrade')
          here()
          upgraded = true
          socket.write(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
          )
          const max = options?.maxMessageBytes ?? maxBytes
          return { socket: nodeWebSocket(socket, head, max), response: upgradedResponse() }
        },
      })
      if (upgraded) return
      here()
      const body = Buffer.from(await response.arrayBuffer())
      let out = `HTTP/1.1 ${response.status} ${response.statusText || STATUS_CODES[response.status] || 'Error'}\r\n`
      response.headers.forEach((v, k) => {
        if (['connection', 'content-length', 'transfer-encoding', 'upgrade'].includes(k)) return
        out += `${k}: ${v}\r\n`
      })
      out += `content-length: ${body.length}\r\nconnection: close\r\n\r\n`
      refuse(Buffer.concat([Buffer.from(out), body]))
    })().catch(() => socket.destroy())
  }
}

/** Node: readings, and V8 heap snapshots streamed as they are written (they can be large). */
export const nodeMemory: Memory = {
  read: processReading,
  snapshot: async () => {
    const chunks: AsyncIterator<Uint8Array> = getHeapSnapshot()[Symbol.asyncIterator]()
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        const { done, value } = await chunks.next()
        if (done) c.close()
        else c.enqueue(value)
      },
      async cancel() {
        await chunks.return?.()
      },
    })
  },
}

/** A Node server's admin requests: the internal endpoints only (`server.admin`). */
const adminListener = (server: FyrqoServer): ((req: NodeRequest, res: NodeResponse) => void) =>
  nodeListener(server, (req) => ({ remoteAddress: req.socket.remoteAddress, admin: true }))

/** The limits `node:http` applies, set on each HTTP server (the TLS one's HTTP/1.1 side reads the same fields). */
function applyLimits(front: Front, opts: Deployed, limited: boolean): void {
  const headersTimeout = opts.limits?.headersTimeout ?? HEADERS_TIMEOUT
  const requestTimeout = opts.limits?.requestTimeout ?? REQUEST_TIMEOUT
  // A connection that waits costs little where it makes room for another one.
  const seconds = limited ? KEEP_ALIVE_TIMEOUT_LIMITED : KEEP_ALIVE_TIMEOUT
  const keepAliveTimeout = (opts.limits?.keepAliveTimeout ?? seconds) * 1000
  const set = [headersTimeout, requestTimeout, HEADERS_TIMEOUT].filter((ms) => ms > 0)
  front.secure?.on('session', (s) => limitSession(s, keepAliveTimeout, requestTimeout))
  Object.assign(front.http, {
    headersTimeout,
    requestTimeout,
    // Node looks for late requests every 30 seconds, which is too seldom for a shorter limit.
    connectionsCheckingInterval: Math.min(...set),
    keepAliveTimeout,
  })
}

/**
 * Opens every address of `opts` (RFC 0031 §4): an HTTP server each, or, with `proxyProtocol`, one HTTP server behind
 * a PROXY-reading `node:net` server on each. Returns the servers and where they listen.
 */
/** Bun's `node:http` doesn't take `ipv6Only`, its `node:net` does: such an address opens through `node:net` there. */
const bunIgnoresV6Only = (address: Address): boolean =>
  'Bun' in globalThis && address.kind === 'tcp' && address.v6Only === true

async function openAll(
  server: FyrqoServer,
  opts: Deployed,
  tls: TlsMaterial | undefined,
  answers: Answers,
  limit: ConnectionLimit | undefined,
): Promise<{ fronts: Front[]; bound: string[]; port: number }> {
  const connection = connectionOf(tls, limit)
  const answer = nodeListener(server, connection, answers, opts.limits?.requestTimeout)
  const listener = limit ? limit.requests(answer) : answer
  const upgrade = nodeUpgradeListener(
    server,
    opts.limits?.bodyBytes ?? REALTIME_MAX_MESSAGE_BYTES,
    connection,
  )
  const front = (): Front => {
    const f = makeFront(tls, listener, opts.limits?.unreadBytes)
    f.http.on('upgrade', (req: NodeRequest, socket: Duplex, rest: Buffer) => {
      if (req.headers.upgrade?.toLowerCase() !== 'websocket')
        return withoutUpgrade(f.http, req, rest)
      limit?.upgrade(req)
      upgrade(req, socket, rest)
    })
    applyLimits(f, opts, limit !== undefined)
    limit?.watchFront(f)
    return f
  }
  const fronts: Front[] = []
  const bound: string[] = []
  let port = 0
  const shared = opts.proxyProtocol ? front() : undefined
  if (shared) fronts.push(shared)
  for (const address of opts.addresses) {
    const f = shared ?? front()
    if (!shared) fronts.push(f)
    const wait = shared && (opts.limits?.headersTimeout ?? HEADERS_TIMEOUT)
    const sockets = await openFront(
      f,
      address,
      wait,
      shared !== undefined || bunIgnoresV6Only(address),
    )
    if (shared) for (const socket of sockets) limit?.watch(socket)
    const [socket = f.http] = sockets
    bound.push(boundText(socket, address))
    const info = socket.address()
    if (!port && info !== null && typeof info === 'object') port = info.port
  }
  return { fronts, bound, port }
}

/**
 * Runs `app` on `node:http` (Node 20+, also Bun and Deno's Node compatibility). With `workers` above 1, this
 * process supervises that many `node:cluster` workers sharing the port, and resolves once they all listen.
 */
export async function serveNode(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Promise<Running> {
  keepLogging()
  const opts = withDeployArgs(options, argv)
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'node' })
  // Bun's `node:http` shares a port the way `Bun.serve` does: spread over processes on Linux only.
  const role = plan(
    opts,
    'Bun' in globalThis && process.platform !== 'linux'
      ? `Bun on ${process.platform} gives every connection to one of the processes sharing a port`
      : null,
  )
  const first = role.role !== 'worker'
  if (first) startNotes(opts)
  // Made (or read) before any worker starts, so they all find the same self-signed certificate.
  const tls = opts.tls
    ? await loadTls(opts.tls, certificateNames(opts.addresses), opts.env)
    : undefined
  if (tls && first) tlsNotes(tls, 'Node', { http2: true, reload: true, clientCert: true })
  if (role.role === 'primary') {
    // Before any worker looks: a slow one could take the socket of a faster one for the file that was left.
    await clearSocketFiles(opts.addresses)
    await refuseTaken(opts)
    const { running, ready } = supervise(role.count, opts)
    await ready
    return running
  }
  if (first) await refuseTaken(opts)
  const others = await joinOthers(app)
  const aside = asAside(opts, role.cores)
  if (aside) return serveAsideWorker(app, aside, { host: 'node', memory: nodeMemory, watchBody })
  const server = serverWith(app, opts, {
    host: 'node',
    // `requestHref` refuses the others.
    oneHost: true,
    memory: nodeMemory,
    watchBody,
    profiler: import.meta.fyrqoHostProfile !== false ? inspectorProfiler : undefined,
    cpu: cpuClocks(opts, role.cores, others && { count: role.count, used: others.used }),
    worker: others,
    asides: others?.asides,
  })
  const answers = new Answers()
  const limit = connectionLimit(opts.limits)
  const { fronts, bound, port } = await openAll(server, opts, tls, answers, limit)
  const admin = opts.admin
    ? await adminFront(server, opts.admin, opts.host, adminListener)
    : undefined
  // `onStart` (RFC 0031 §5) once every listener is open; a throw closes them and stops the start.
  await startOrClose(server, opts, async () => {
    for (const f of fronts) destroyFront(f)
    admin?.closeAllConnections()
    await Promise.all([...fronts.map(closeFront), admin ? closeAdmin(admin) : undefined])
  })
  let unwatch = (): void => {}
  if (tls) {
    const pem = (path: string): Buffer => readFileSync(path)
    unwatch = watchCertificate(
      tls,
      (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs,
      () => {
        if (!tls.files) return
        const ca = tls.clientCa ? { ca: tls.clientCa } : {}
        const context = { cert: pem(tls.files.cert), key: pem(tls.files.key), ...ca }
        for (const f of fronts) f.secure?.setSecureContext(context)
      },
    )
  }
  const firstTcp = opts.addresses.find((a) => a.kind === 'tcp')
  const shown =
    !firstTcp || firstTcp.host === '0.0.0.0' || firstTcp.host === '::' ? 'localhost' : firstTcp.host
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL(
      `${tls ? 'https' : 'http'}://${shown.includes(':') ? `[${shown}]` : shown}:${port}/`,
    ),
    port,
    addresses: bound,
    ...(admin ? { admin: adminUrl(admin) } : {}),
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          unwatch()
          // Resolves once every connection has ended.
          await Promise.all([...fronts.map(closeFront), admin ? closeAdmin(admin) : undefined])
        },
        () => {
          for (const f of fronts) destroyFront(f)
          admin?.closeAllConnections()
        },
        () => answers.count,
      ),
  }
  removeSignals = onSignals(opts, running.stop, { server })
  listening()
  return running
}
