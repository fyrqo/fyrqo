import { KEEP_ALIVE_TIMEOUT } from '#config/defaults'
import { withDeployArgs } from '../args.ts'
import type { Files } from '../files.ts'
import type { Memory } from '../profile.ts'
import { createServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { isUpgraded, SocketShim, type UpgradeWebSocket, upgradedResponse } from '../websocket.ts'
import { processReading } from './memory.ts'

/** `Bun.file` streams with sendfile where it can. */
export const bunFiles: Files = {
  async stat(path) {
    const file = Bun.file(path)
    try {
      const info = await file.stat()
      return info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
    } catch {
      return null
    }
  },
  body(path, start, end) {
    const file = Bun.file(path)
    return start === 0 && end === file.size - 1 ? file : file.slice(start, end + 1)
  },
}

/** Streamed responses (SSE, streamed pages) must not be cut by the idle timeout. */
const streaming = (r: Response): boolean =>
  !!r.body &&
  !r.headers.has('content-length') &&
  (r.headers.get('content-type')?.startsWith('text/event-stream') === true ||
    r.headers.get('x-accel-buffering') === 'no')

/** WebSocket upgrades on Bun: the shim travels as the socket's `data`. */
export function bunUpgrader(srv: {
  upgrade(request: Request, options: { data: unknown }): boolean
}): UpgradeWebSocket {
  return (request) => {
    const socket = new SocketShim()
    if (!srv.upgrade(request, { data: { fyrqo: socket } }))
      throw new Error('WebSocket upgrade failed')
    return { socket, response: upgradedResponse() }
  }
}

type BunWs = { data: unknown; send(t: string): void; close(c?: number, r?: string): void }
const shimOf = (ws: BunWs): SocketShim | undefined =>
  (ws.data as { fyrqo?: SocketShim } | undefined)?.fyrqo

/** `websocket` handlers for `Bun.serve` that feed upgraded sockets to their shims. */
export const bunWebSocket = {
  open(ws: BunWs) {
    shimOf(ws)?.open(
      (t) => ws.send(t),
      (c, r) => ws.close(c, r),
    )
  },
  message(ws: BunWs, message: string | Uint8Array) {
    shimOf(ws)?.message(typeof message === 'string' ? message : new TextDecoder().decode(message))
  },
  close(ws: BunWs) {
    shimOf(ws)?.ended()
  },
}

/** Bun: readings, and heap snapshots in V8's format (Chrome DevTools opens them). */
export const bunMemory: Memory = {
  read: processReading,
  snapshot: async () => Bun.generateHeapSnapshot('v8'),
}

/** Runs `app` with `Bun.serve`. */
export function serveBun(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Running {
  const opts = withDeployArgs(options, argv)
  const server = createServer(app, opts, { files: bunFiles, host: 'bun', memory: bunMemory })
  const bun = Bun.serve({
    port: opts.port,
    hostname: opts.host,
    idleTimeout: opts.limits?.keepAliveTimeout ?? KEEP_ALIVE_TIMEOUT,
    // One more byte than the limit, so our own check answers with a clear 413.
    ...(opts.limits?.bodyBytes !== undefined
      ? { maxRequestBodySize: opts.limits.bodyBytes + 1 }
      : {}),
    async fetch(request, srv) {
      const response = await server.fetch(request, {
        remoteAddress: srv.requestIP(request)?.address,
        upgradeWebSocket: bunUpgrader(srv),
      })
      // Upgraded: Bun has answered the handshake.
      if (isUpgraded(response)) return undefined
      if (streaming(response)) srv.timeout(request, 0)
      return response
    },
    websocket: bunWebSocket,
  })
  let removeSignals = (): void => {}
  const running: Running = {
    url: new URL(bun.url.href),
    port: bun.port as number,
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          // Graceful: no new connections; resolves when open responses are done.
          await bun.stop(false)
        },
        () => {
          void bun.stop(true)
        },
      ),
  }
  removeSignals = onSignals(opts, running.stop)
  return running
}
