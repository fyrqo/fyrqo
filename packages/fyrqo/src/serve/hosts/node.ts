import { readFileSync, statSync } from 'node:fs'
import {
  createServer as createHttpServer,
  Server as HttpServer,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
} from 'node:http'
import { createSecureServer, type Http2Session } from 'node:http2'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex, Writable } from 'node:stream'
import { Readable } from 'node:stream'
import { getHeapSnapshot } from 'node:v8'
import {
  HEADERS_TIMEOUT,
  KEEP_ALIVE_TIMEOUT,
  REALTIME_MAX_MESSAGE_BYTES,
  REQUEST_TIMEOUT,
} from '#config/defaults'
import { withDeployArgs } from '../args.ts'
import { webStream } from '../files.ts'
import { serveJobsOnly } from '../jobs.ts'
import type { Memory } from '../profile.ts'
import { validHost } from '../proxy.ts'
import { createServer, type FyrqoServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import { tlsNotes, watchCertificate } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { acceptKey, nodeWebSocket, upgradedResponse } from '../websocket.ts'
import { listening, plan, supervise } from './cluster.ts'
import { inspectorProfiler } from './inspector.ts'
import { processReading } from './memory.ts'

/** A request from `node:http`, or from `node:http2` (HTTP/2, or HTTP/1.1 on a TLS server that offers both). */
export type NodeRequest = Readable & {
  headers: IncomingHttpHeaders
  rawHeaders: string[]
  url?: string | undefined
  method?: string | undefined
  socket: { remoteAddress?: string | undefined }
}

/** Its response: the methods both `node:http` and `node:http2` have. */
export type NodeResponse = Writable & {
  readonly headersSent: boolean
  writeHead(status: number, message: string | undefined, headers: OutgoingHttpHeaders): unknown
}

/** Headers that only HTTP/1.1 has; on an HTTP/2 stream Node refuses them. */
const HTTP1_ONLY = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
])

/**
 * The request's URL: the scheme and `Host`, then the path and query of the request target, set
 * one by one so the target can never name another host (`//evil.example/a` is a path). `null`
 * when `Host` is not a host.
 */
export function requestUrl(req: NodeRequest): URL | null {
  // HTTP/2 names the host in `:authority`; HTTP/1.1 in `Host`.
  const authority = req.headers[':authority']
  const host = req.headers.host ?? (typeof authority === 'string' ? authority : 'localhost')
  if (!validHost(host)) return null
  const secure = (req.socket as { encrypted?: boolean }).encrypted === true
  const url = new URL(`${secure ? 'https' : 'http'}://${host}/`)
  // A target has no fragment; the absolute form (RFC 9112 §3.2.2) only lends its path and query;
  // `*` (OPTIONS) is `/`.
  let target = (req.url ?? '/').split('#')[0] as string
  if (!target.startsWith('/')) target = URL.canParse(target) ? pathOf(new URL(target)) : '/'
  const q = target.indexOf('?')
  url.pathname = q < 0 ? target : target.slice(0, q)
  url.search = q < 0 ? '' : target.slice(q)
  return url
}

const pathOf = (u: URL): string => u.pathname + u.search

/** A Node request → WinterTC `Request`, aborted when the client goes away. `null`: a bad `Host`. */
export function toRequest(req: NodeRequest, res: NodeResponse): Request | null {
  const url = requestUrl(req)
  if (!url) return null
  const headers = headersOf(req)
  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableFinished) controller.abort()
  })
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(url, {
    method: req.method ?? 'GET',
    headers,
    signal: controller.signal,
    ...(hasBody ? { body: webStream(Readable.toWeb(req)), duplex: 'half' } : {}),
  } as RequestInit)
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

/** Writes a WinterTC `Response` to Node, streaming with backpressure; stops if the client leaves. */
export async function writeResponse(
  response: Response,
  res: NodeResponse,
  head: boolean,
): Promise<void> {
  const http2 = 'stream' in res
  const out: Record<string, string | string[]> = {}
  response.headers.forEach((v, k) => {
    if (k !== 'set-cookie' && !(http2 && HTTP1_ONLY.has(k))) out[k] = v
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length) out['set-cookie'] = cookies
  res.writeHead(response.status, response.statusText || undefined, out)
  if (!response.body || head) {
    res.end()
    await response.body?.cancel().catch(() => {})
    return
  }
  // Each chunk goes out as soon as it exists (streamed pages, SSE).
  if ('flushHeaders' in res && typeof res.flushHeaders === 'function') res.flushHeaders()
  const reader = response.body.getReader()
  // A client that leaves while the loop waits for the next chunk cancels the body there and then, so the render
  // and its compressor (native memory, outside the heap) end now, not when a chunk that has nowhere to go arrives.
  const gone = (): void => void reader.cancel().catch(() => {})
  res.once('close', gone)
  try {
    for (;;) {
      if (res.destroyed) break
      const { done, value } = await reader.read()
      if (done || res.destroyed) break
      if (!res.write(value))
        await new Promise<void>((resolve) => {
          // `close` may have fired already: waiting for it then would hold the body forever.
          if (res.destroyed) return resolve()
          res.once('drain', resolve).once('close', resolve)
        })
    }
    if (res.destroyed) await reader.cancel()
    else res.end()
  } catch (e) {
    res.destroy(e as Error)
  } finally {
    res.off('close', gone)
  }
}

export function nodeListener(server: FyrqoServer): (req: NodeRequest, res: NodeResponse) => void {
  return (req, res) => {
    void (async () => {
      try {
        const request = toRequest(req, res)
        if (!request) {
          res.writeHead(400, undefined, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Bad Request: invalid Host header')
          return
        }
        const response = await server.fetch(request, {
          remoteAddress: req.socket.remoteAddress,
        })
        await writeResponse(response, res, req.method === 'HEAD')
      } catch (e) {
        console.error('[fyrqo]', e)
        if (!res.headersSent)
          res.writeHead(500, undefined, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Internal Server Error')
      }
    })()
  }
}

/** `upgrade` events: the app decides; a 101 from `upgradeWebSocket` completes the handshake. */
export function nodeUpgradeListener(
  server: FyrqoServer,
  maxBytes: number,
): (req: NodeRequest, socket: Duplex, head: Buffer) => void {
  return (req, socket, head) => {
    void (async () => {
      const url = requestUrl(req)
      if (!url) {
        socket.end('HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n')
        return
      }
      const headers = headersOf(req)
      const request = new Request(url, { method: req.method ?? 'GET', headers })
      let upgraded = false
      const response = await server.fetch(request, {
        remoteAddress: req.socket.remoteAddress,
        upgradeWebSocket: (r) => {
          const key = r.headers.get('sec-websocket-key')
          if (!key || r.headers.get('sec-websocket-version') !== '13')
            throw new Error('Bad WebSocket handshake')
          upgraded = true
          socket.write(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
          )
          return { socket: nodeWebSocket(socket, head, maxBytes), response: upgradedResponse() }
        },
      })
      if (upgraded) return
      // Not upgraded: answer over the raw socket and close it.
      const body = Buffer.from(await response.arrayBuffer())
      let out = `HTTP/1.1 ${response.status} ${response.statusText || 'Error'}\r\n`
      response.headers.forEach((v, k) => {
        out += `${k}: ${v}\r\n`
      })
      out += `content-length: ${body.length}\r\nconnection: close\r\n\r\n`
      socket.end(Buffer.concat([Buffer.from(out), body]))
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

/**
 * Runs `app` on `node:http` (Node 20+, also Bun and Deno's Node compatibility). With `workers` above 1, this
 * process supervises that many `node:cluster` workers sharing the port, and resolves once they all listen.
 */
export async function serveNode(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Promise<Running> {
  const opts = withDeployArgs(options, argv)
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'node' })
  // Bun's `node:http` shares a port the way `Bun.serve` does: spread over processes on Linux only.
  const role = plan(
    opts,
    'Bun' in globalThis && process.platform !== 'linux'
      ? `Bun on ${process.platform} gives every connection to one of the processes sharing a port`
      : null,
  )
  if (opts.tls && role.role !== 'worker') tlsNotes(opts.tls, 'Node', { http2: true, reload: true })
  if (role.role === 'primary') {
    const { running, ready } = supervise(role.count, opts)
    await ready
    return running
  }
  const server = createServer(app, opts, {
    host: 'node',
    memory: nodeMemory,
    profiler: inspectorProfiler,
    cpu: role.cpu,
    cores: role.cores,
  })
  const listener = nodeListener(server)
  const tls = opts.tls
  // HTTPS: HTTP/2, or HTTP/1.1 for a client that asks for it (and for WebSocket upgrades), on one port.
  const pem = (path: string): Buffer => readFileSync(path)
  const secure = tls
    ? createSecureServer({ allowHTTP1: true, cert: pem(tls.cert), key: pem(tls.key) }, listener)
    : undefined
  const http = secure ?? createHttpServer(listener)
  // Without TLS, the plain server: its own way to close idle and open connections.
  const plain = http instanceof HttpServer ? http : undefined
  http.on(
    'upgrade',
    nodeUpgradeListener(server, opts.limits?.bodyBytes ?? REALTIME_MAX_MESSAGE_BYTES),
  )
  // The HTTP/1.1 limits; the TLS server's HTTP/1.1 side reads the same fields.
  Object.assign(http, {
    headersTimeout: opts.limits?.headersTimeout ?? HEADERS_TIMEOUT,
    requestTimeout: opts.limits?.requestTimeout ?? REQUEST_TIMEOUT,
    keepAliveTimeout: (opts.limits?.keepAliveTimeout ?? KEEP_ALIVE_TIMEOUT) * 1000,
  })
  // What a stop closes on the TLS server, which has no `closeIdleConnections`: HTTP/2 sessions get a GOAWAY, and a
  // forced stop ends every socket.
  const sessions = new Set<Http2Session>()
  const sockets = new Set<Socket>()
  let unwatch = (): void => {}
  if (secure && tls) {
    secure.on('session', (session: Http2Session) => {
      sessions.add(session)
      session.once('close', () => sessions.delete(session))
    })
    secure.on('secureConnection', (socket: Socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    })
    unwatch = watchCertificate(
      tls,
      (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs,
      () => secure.setSecureContext({ cert: pem(tls.cert), key: pem(tls.key) }),
    )
  }
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port, opts.host, () => {
      http.off('error', reject)
      resolve()
    })
  })
  const { port } = http.address() as AddressInfo
  const shown = opts.host === '0.0.0.0' || opts.host === '::' ? 'localhost' : opts.host
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL(
      `${tls ? 'https' : 'http'}://${shown.includes(':') ? `[${shown}]` : shown}:${port}/`,
    ),
    port,
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        () =>
          new Promise<void>((resolve) => {
            removeSignals()
            unwatch()
            // Resolves once every connection has ended.
            http.close(() => resolve())
            for (const session of sessions) session.close()
            plain?.closeIdleConnections()
          }),
        () => {
          for (const socket of sockets) socket.destroy()
          plain?.closeAllConnections()
        },
      ),
  }
  removeSignals = onSignals(opts, running.stop)
  listening()
  return running
}
