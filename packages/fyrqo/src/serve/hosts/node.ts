import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { Readable } from 'node:stream'
import { getHeapSnapshot } from 'node:v8'
import {
  HEADERS_TIMEOUT,
  KEEP_ALIVE_TIMEOUT,
  REALTIME_MAX_MESSAGE_BYTES,
  REQUEST_TIMEOUT,
} from '#config/defaults'
import { withDeployArgs } from '../args.ts'
import type { Memory } from '../profile.ts'
import { validHost } from '../proxy.ts'
import { createServer, type FyrqoServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { acceptKey, nodeWebSocket, upgradedResponse } from '../websocket.ts'
import { listening, plan, supervise } from './cluster.ts'
import { processReading } from './memory.ts'

/**
 * The request's URL: the scheme and `Host`, then the path and query of the request target, set
 * one by one so the target can never name another host (`//evil.example/a` is a path). `null`
 * when `Host` is not a host.
 */
export function requestUrl(req: IncomingMessage): URL | null {
  const host = req.headers.host ?? 'localhost'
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

/** `IncomingMessage` → WinterTC `Request`, aborted when the client goes away. `null`: a bad `Host`. */
export function toRequest(req: IncomingMessage, res: ServerResponse): Request | null {
  const url = requestUrl(req)
  if (!url) return null
  const headers = new Headers()
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    headers.append(req.rawHeaders[i] as string, req.rawHeaders[i + 1] as string)
  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableFinished) controller.abort()
  })
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  return new Request(url, {
    method: req.method ?? 'GET',
    headers,
    signal: controller.signal,
    ...(hasBody ? { body: Readable.toWeb(req) as unknown as ReadableStream, duplex: 'half' } : {}),
  } as RequestInit)
}

/** Writes a WinterTC `Response` to Node, streaming with backpressure; stops if the client leaves. */
export async function writeResponse(
  response: Response,
  res: ServerResponse,
  head: boolean,
): Promise<void> {
  const out: Record<string, string | string[]> = {}
  response.headers.forEach((v, k) => {
    if (k !== 'set-cookie') out[k] = v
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
  res.flushHeaders()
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

export function nodeListener(
  server: FyrqoServer,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    void (async () => {
      try {
        const request = toRequest(req, res)
        if (!request) {
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          res.end('Bad Request: invalid Host header')
          return
        }
        const response = await server.fetch(request, {
          remoteAddress: req.socket.remoteAddress,
        })
        await writeResponse(response, res, req.method === 'HEAD')
      } catch (e) {
        console.error('[fyrqo]', e)
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('Internal Server Error')
      }
    })()
  }
}

/** `upgrade` events: the app decides; a 101 from `upgradeWebSocket` completes the handshake. */
export function nodeUpgradeListener(
  server: FyrqoServer,
  maxBytes: number,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  return (req, socket, head) => {
    void (async () => {
      const url = requestUrl(req)
      if (!url) {
        socket.end('HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n')
        return
      }
      const headers = new Headers()
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        headers.append(req.rawHeaders[i] as string, req.rawHeaders[i + 1] as string)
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
  // Bun's `node:http` shares a port the way `Bun.serve` does: spread over processes on Linux only.
  const role = plan(
    opts,
    'Bun' in globalThis && process.platform !== 'linux'
      ? `Bun on ${process.platform} gives every connection to one of the processes sharing a port`
      : null,
  )
  if (role.role === 'primary') {
    const { running, ready } = supervise(role.count, opts)
    await ready
    return running
  }
  const server = createServer(app, opts, {
    host: 'node',
    memory: nodeMemory,
    cpu: role.cpu,
    cores: role.cores,
  })
  const http = createHttpServer(nodeListener(server))
  http.on(
    'upgrade',
    nodeUpgradeListener(server, opts.limits?.bodyBytes ?? REALTIME_MAX_MESSAGE_BYTES),
  )
  http.headersTimeout = opts.limits?.headersTimeout ?? HEADERS_TIMEOUT
  http.requestTimeout = opts.limits?.requestTimeout ?? REQUEST_TIMEOUT
  http.keepAliveTimeout = (opts.limits?.keepAliveTimeout ?? KEEP_ALIVE_TIMEOUT) * 1000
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
    url: new URL(`http://${shown.includes(':') ? `[${shown}]` : shown}:${port}/`),
    port,
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        () =>
          new Promise<void>((resolve) => {
            removeSignals()
            // Resolves once every connection has ended.
            http.close(() => resolve())
            http.closeIdleConnections()
          }),
        () => {
          http.closeAllConnections()
        },
      ),
  }
  removeSignals = onSignals(opts, running.stop)
  listening()
  return running
}
