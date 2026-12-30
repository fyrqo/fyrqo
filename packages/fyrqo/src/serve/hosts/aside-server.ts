/** A process beside the workers of a JavaScript server (RFC 0052): it answers what they hand on. */
import { createServer } from 'node:http'
import { setPriority } from 'node:os'
import {
  ASIDE_HOLD,
  ASIDE_IDLE,
  ASIDE_LONG,
  ASIDE_PRIORITY,
  ASIDE_WANT,
} from '#config/defaults-hosts'
import type { Deployed } from '../args.ts'
import { HANDED_HEADER, outcomeApart, readHanded, TOOK_HEADER } from '../aside.ts'
import { type FyrqoServer, type ServerInternals, serverWith } from '../server.ts'
import { Answers, drainAndClose, type Running, shutdownTimeout, startOrClose } from '../shutdown.ts'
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

/** Who runs in this process: all at once, but for a trial, which is alone. */
class Turns {
  running = 0
  /** Since the process began. */
  begun = 0
  #trials = 0
  #last: Promise<void> = Promise.resolve()
  #empty: () => void = () => {}

  /** Waits until no trial runs, and counts the request. */
  async begin(): Promise<void> {
    while (this.#trials > 0) await this.#last
    this.#enter()
  }

  /** Waits until nothing runs. Nothing else begins before the trial ends, or has had `ASIDE_HOLD` milliseconds. */
  async beginAlone(): Promise<() => void> {
    this.#trials++
    const before = this.#last
    let free = (): void => {}
    this.#last = new Promise((resolve) => {
      free = resolve
    })
    await before
    if (this.running > 0)
      await new Promise<void>((resolve) => {
        this.#empty = resolve
      })
    this.#enter()
    const release = (): void => {
      clearTimeout(late)
      if (!open) return
      open = false
      this.#trials--
      free()
    }
    let open = true
    const late = setTimeout(release, ASIDE_HOLD)
    return release
  }

  #enter(): void {
    this.running++
    this.begun++
  }

  end(): void {
    if (--this.running === 0) this.#empty()
  }
}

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

/**
 * `server`, whose answers say how long they took: what `clock` says when nothing else ran meanwhile, and as much at most
 * when that is little. `busy`: more run than one.
 */
function timed(server: FyrqoServer, clock: () => number, busy: () => void): FyrqoServer['fetch'] {
  const turns = new Turns()
  return async (request, connection) => {
    const release = connection?.handed?.trial ? await turns.beginAlone() : await turns.begin()
    const alone = turns.running === 1
    const { begun } = turns
    if (!alone) busy()
    const [from, since] = [clock(), performance.now()]
    try {
      const apart = connection?.handed?.acted ? outcomeApart(request) : undefined
      const answer = await (apart
        ? server.fetch(apart.request, { ...connection, acted: apart.acted })
        : server.fetch(request, connection))
      // Deno's clock counts in steps of ten milliseconds.
      const took = Math.min((clock() - from) / 1000, performance.now() - since)
      if (took >= ASIDE_LONG && !(alone && turns.begun === begun)) return answer
      return withTook(answer, took)
    } finally {
      turns.end()
      release?.()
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
  const fetch = timed(server, cpu?.thread ?? (() => Number.NaN), busy)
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
