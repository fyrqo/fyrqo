/** The port of the dev server: whose request it is, what a server gives an app for one, and how all of them stop. */
import { PREVIEW_HOST } from '#config/defaults'
import { limitBody } from '#serve'
import { bunWebSocket, withBunFile } from '#serve/bun'
import { refuseHost } from './dev-hosts.ts'
import { listen } from './listen.ts'

/** What a dev app's requests need of the server they came through: upgrades and per-request timeouts. */
export interface DevSocketServer {
  remoteAddress?: string | undefined
  upgrade(request: Request, options: { data: DevSocket }): boolean
  timeout(request: Request, seconds: number): void
}

/** One app being developed (the app, or one service): its builds, watchers and requests. */
export interface DevApp {
  /** The service's name, or `''` for the app. */
  name: string
  /** `services.<name>.hosts`: on the shared port, requests for these hosts come here. */
  hosts: string[]
  /** All host names that it answers for, besides `localhost` and addresses. */
  readonly names: readonly string[]
  /** Its route list has `/<name>` in it: its addresses have the prefix without the shared port, too. */
  readonly prefixed: boolean
  /** Whether a path is one of its build's files, which pages ask for without the prefix `/<name>`. */
  built(path: string): boolean
  /** Its port when it listens on its own (`dev.servicePorts`): its `port`, else the dev port. */
  port: number
  portAttempts: number
  /** The live-update topic its open pages subscribe to. */
  topic: string
  /** Answers a request (`undefined`: upgraded to a WebSocket). */
  fetch(request: Request, srv: DevSocketServer): Promise<Response | undefined>
  /** Set once it is served: where its live updates go. */
  publish: (message: string) => void
  /** `onStop`, the platform, the session folder: what a dev server stops on exit. */
  stop(): Promise<void>
}

/** The data of a dev server's WebSocket: a page's live updates (`reload`, its topic) or a channel's socket. */
export type DevSocket = { fyrqo?: unknown; reload?: string; error?: string } | undefined

/** `answer` for a request whose body is within the server's limit. The console says which option stopped a larger one. */
export async function withinLimit(
  request: Request,
  limit: number,
  say: string,
  answer: (request: Request) => Promise<Response | undefined>,
): Promise<Response | undefined> {
  const body = limitBody(request, limit)
  const refuse = (response: Response): Response => {
    console.warn(
      `  ${say}${request.method} ${new URL(request.url).pathname}: 413, its body is larger than server.limits.bodyBytes (${limit})`,
    )
    return response
  }
  if (body instanceof Response) return refuse(body)
  try {
    const response = await answer(body.request)
    const refused = body.refused()
    return refused ? refuse(refused) : response
  } catch (e) {
    const refused = body.refused()
    if (refused) return refuse(refused)
    throw e
  }
}

/** Serves dev apps on one port: `pick` chooses the app of each request (and the request it gets). */
export function serveDev(
  pick: (request: Request) => { app: DevApp; request: Request } | undefined,
  port: number,
  options: { strict: boolean; attempts: number; host?: string | undefined },
): { server: ReturnType<typeof Bun.serve<DevSocket>>; port: number; moved: boolean } {
  return listen(
    (p) =>
      Bun.serve<DevSocket>({
        port: p,
        hostname: options.host ?? PREVIEW_HOST,
        // Each app holds its own limit (`withinLimit`).
        maxRequestBodySize: Number.MAX_SAFE_INTEGER,
        async fetch(request, srv) {
          // HTTP/1.0 without a Host header: the request has no address.
          const to = URL.canParse(request.url) ? pick(request) : undefined
          if (!to) return new Response('Not found', { status: 404 })
          const refusal = refuseHost(to.request, to.app.names, options.host ?? PREVIEW_HOST)
          if (refusal) return refusal
          srv.timeout(request, 0)
          // The server upgrades and times out the request it was given, whatever the app was handed.
          const answer = await to.app.fetch(to.request, {
            remoteAddress: srv.requestIP(request)?.address,
            upgrade: (_r, o) => srv.upgrade(request, o),
            timeout: (_r, s) => srv.timeout(request, s),
          })
          return answer && withBunFile(answer)
        },
        websocket: {
          // Those of the app's channels, all of them. They let a page's live updates be.
          ...bunWebSocket,
          open(ws) {
            if (ws.data?.reload === undefined) return bunWebSocket.open(ws)
            ws.subscribe(ws.data.reload)
            if (ws.data.error) ws.send(JSON.stringify({ type: 'error', message: ws.data.error }))
          },
        },
      }),
    port,
    { strict: options.strict, attempts: options.attempts },
  )
}

/** Stops the dev apps on SIGINT and SIGTERM, then leaves. */
export function stopOnSignals(apps: readonly DevApp[]): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await Promise.race([Promise.all(apps.map((a) => a.stop())).catch(() => {}), Bun.sleep(5000)])
      process.exit(0)
    })
  }
}
