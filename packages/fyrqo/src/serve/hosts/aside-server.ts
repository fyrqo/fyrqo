/** A process beside the workers of a JavaScript server (RFC 0052): it answers what they hand on. */
import { createServer } from 'node:http'
import { setPriority } from 'node:os'
import { ASIDE_IDLE, ASIDE_PRIORITY, ASIDE_WANT } from '#config/defaults-hosts'
import type { Deployed } from '../args.ts'
import { HANDED_HEADER, outcomeApart, readHanded, TOOK_HEADER } from '../aside.ts'
import { type FyrqoServer, type ServerInternals, serverWith } from '../server.ts'
import { Answers, drainAndClose, type Running, shutdownTimeout, startOrClose } from '../shutdown.ts'
import { Timed } from '../timed.ts'
import type { AppLike } from '../types.ts'
import { cpuClocks } from './allowance.ts'
import type { AsideMessage } from './aside.ts'
import { nodeListener } from './node.ts'

/** What the worker does itself, with the answer that it gets. */
const BY_WORKER = {
  compression: false,
  health: false,
  logs: false,
  metrics: false,
  profile: false,
  requestId: false,
  telemetry: false,
  trustProxy: false,
} as const

/** `answer`, with the time. The same one where it lets us: a host knows how long the body of its own answers is. */
function withTook(answer: Response, took: number): Response {
  try {
    answer.headers.set(TOOK_HEADER, String(took))
    return answer
  } catch {
    // One that the app has from `fetch()`: its headers can't change.
    const { status, headers } = answer
    const said = new Response(answer.body, { status, headers })
    said.headers.set(TOOK_HEADER, String(took))
    return said
  }
}

/** `server`, whose answers say how long they took (`Timed`). */
function timed(server: FyrqoServer, times: Timed): FyrqoServer['fetch'] {
  return async (request, connection) => {
    const done = await times.begin(connection?.handed?.trial === true)
    try {
      const apart = connection?.handed?.acted ? outcomeApart(request) : undefined
      const answer = await (apart
        ? server.fetch(apart.request, { ...connection, acted: apart.acted })
        : server.fetch(request, connection))
      const took = done()
      return took === undefined ? answer : withTook(answer, took)
    } finally {
      done()
    }
  }
}

/**
 * Serves what the workers hand on, at the Unix socket `path`. `say` reaches the supervisor, and `ended` is called once
 * nobody has asked for a while.
 */
export async function serveAside(
  app: AppLike,
  opts: Deployed,
  path: string,
  internals: Pick<ServerInternals, 'host' | 'memory' | 'watchBody'> & { cores: number },
  say: (message: AsideMessage) => void,
  ended: () => void,
): Promise<{ running: Running; server: FyrqoServer }> {
  try {
    // Small answers come first. On Linux this is the priority of the thread that calls it.
    setPriority(ASIDE_PRIORITY)
  } catch {
    // Not every system lets a program do that.
  }
  const clocks = cpuClocks(opts, internals.cores, undefined, true)
  // Its own thread only: on Deno the workers are in the same process.
  const cpu = clocks && { ...clocks, process: clocks.thread }
  const { admin: _admin, static: _static, ...rest } = opts
  const server = serverWith(app, { ...rest, ...BY_WORKER, jobs: 'off' }, { ...internals, cpu })
  const answers = new Answers()
  let told = 0
  const busy = (): void => {
    const now = performance.now()
    if (now - told < ASIDE_WANT) return
    told = now
    say({ fyrqo: 'aside' })
  }
  const fetch = timed(server, new Timed(cpu?.thread ?? (() => Number.NaN), busy))
  let used = performance.now()
  const listener = nodeListener(
    { ...server, fetch },
    (req) => {
      used = performance.now()
      const handed = readHanded(String(req.headers[HANDED_HEADER]))
      return { handed, remoteAddress: handed.ip, counted: handed.counted }
    },
    answers,
  )
  const http = createServer(listener)
  // The workers wait for as long as their visitors do.
  Object.assign(http, { headersTimeout: 0, requestTimeout: 0, timeout: 0 })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(path, resolve)
  })
  const close = (): Promise<void> => new Promise((resolve) => void http.close(() => resolve()))
  await startOrClose(server, opts, async () => http.closeAllConnections())
  const running: Running = {
    url: new URL('http://localhost/'),
    port: 0,
    addresses: [`unix:${path}`],
    stop: () => {
      clearInterval(idle)
      return drainAndClose(
        server,
        shutdownTimeout(opts),
        async () => {
          const closed = close()
          http.closeIdleConnections()
          await closed
        },
        () => http.closeAllConnections(),
        () => answers.count,
      )
    },
  }
  let leaving = false
  const idle = setInterval(() => {
    if (answers.count > 0 || performance.now() - used < ASIDE_IDLE) return
    // What a worker sends before it hears of that still has its answer: the end waits for one more look.
    if (leaving) return ended()
    leaving = true
    say({ fyrqo: 'leaves' })
  }, ASIDE_IDLE / 10)
  say({ fyrqo: 'beside', path })
  return { running, server }
}
