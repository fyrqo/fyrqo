import { KEEP_ALIVE_TIMEOUT } from '#config/defaults'
import { withDeployArgs } from '../args.ts'
import type { Files } from '../files.ts'
import { serveJobsOnly } from '../jobs.ts'
import type { Memory } from '../profile.ts'
import { createServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import { tlsNotes } from '../tls.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { isUpgraded, SocketShim, type UpgradeWebSocket, upgradedResponse } from '../websocket.ts'
import { listening, plan, supervise } from './cluster.ts'
import { inspectorProfiler } from './inspector.ts'
import { processReading } from './memory.ts'

/** Bun spreads the connections of a shared port (`reusePort`) over processes on Linux only. */
const noSharedPort =
  process.platform === 'linux'
    ? null
    : `Bun on ${process.platform} gives every connection to one of the processes sharing a port`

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

/** Bun's CPU profiler: `node:inspector`, which Bun implements over JavaScriptCore's sampling profiler. */
export const bunProfiler = inspectorProfiler

/** Bun: readings, and heap snapshots in V8's format (Chrome DevTools opens them). */
export const bunMemory: Memory = {
  read: processReading,
  snapshot: async () => Bun.generateHeapSnapshot('v8'),
}

/**
 * Runs `app` with `Bun.serve`. With `workers` above 1 (on Linux), this process supervises that many copies of
 * itself sharing the port, and the `Running` it returns stops them all.
 */
export function serveBun(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Running {
  const opts = withDeployArgs(options, argv)
  if (opts.jobs === 'only') return serveJobsOnly(app, opts, { host: 'bun', memory: bunMemory })
  const role = plan(opts, noSharedPort)
  // Said once, by the process that starts: `Bun.serve` speaks HTTP/1.1 over TLS and reads the files at start.
  if (opts.tls && role.role !== 'worker') tlsNotes(opts.tls, 'Bun', { http2: false, reload: false })
  if (role.role === 'primary') {
    const { running, ready } = supervise(role.count, opts)
    // A worker that can't start is said, and stops the supervisor.
    ready.catch(() => {})
    return running
  }
  const server = createServer(app, opts, {
    files: bunFiles,
    host: 'bun',
    memory: bunMemory,
    profiler: bunProfiler,
    cpu: role.cpu,
    cores: role.cores,
  })
  const tls = opts.tls
  const bun = Bun.serve({
    port: opts.port,
    hostname: opts.host,
    ...(tls ? { tls: { cert: Bun.file(tls.cert), key: Bun.file(tls.key) } } : {}),
    // Workers share the port; Linux spreads the connections over them.
    ...(role.role === 'worker' ? { reusePort: true } : {}),
    idleTimeout: opts.limits?.keepAliveTimeout ?? KEEP_ALIVE_TIMEOUT,
    // One more byte than the limit, so our own check answers with a clear 413.
    ...(opts.limits?.bodyBytes !== undefined
      ? { maxRequestBodySize: opts.limits.bodyBytes + 1 }
      : {}),
    async fetch(request, srv) {
      const response = await server.fetch(request, {
        remoteAddress: srv.requestIP(request)?.address,
        upgradeWebSocket: bunUpgrader(srv),
        // A CPU profile answers after its seconds; Bun's idle timeout would cut it.
        untimed: () => srv.timeout(request, 0),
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
  listening()
  return running
}
