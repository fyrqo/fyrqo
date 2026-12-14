import { withDeployArgs } from '../args.ts'
import { createServer } from '../server.ts'
import { drainAndClose, onSignals, type Running, shutdownTimeout } from '../shutdown.ts'
import type { AppLike, ServeOptions } from '../types.ts'
import { SocketShim } from '../websocket.ts'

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
  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number }
  upgradeWebSocket(request: Request): { socket: DenoSocket; response: Response }
  serve(
    options: { port: number; hostname: string; signal?: AbortSignal; onListen?: () => void },
    handler: (request: Request, info: { remoteAddr: { hostname: string } }) => Promise<Response>,
  ): DenoServer
}

/** Runs `app` with `Deno.serve`. */
export function serveDeno(
  app: AppLike,
  options: ServeOptions = {},
  argv: readonly string[] = [],
): Running {
  const deno = (globalThis as unknown as { Deno: DenoLike }).Deno
  const opts = withDeployArgs(options, argv)
  // Deno has no heap snapshot API for a running program: readings only.
  const server = createServer(app, opts, {
    host: 'deno',
    memory: { read: () => deno.memoryUsage() },
  })
  const abort = new AbortController()
  const ds = deno.serve(
    { port: opts.port, hostname: opts.host, signal: abort.signal, onListen: () => {} },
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
    url: new URL(`http://${shown}:${ds.addr.port}/`),
    port: ds.addr.port,
    stop: () =>
      drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          removeSignals()
          // Stops accepting and resolves when in-flight requests are done.
          await ds.shutdown()
        },
        () => abort.abort(),
      ),
  }
  removeSignals = onSignals(opts, running.stop)
  return running
}
