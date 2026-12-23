/**
 * The time limits of a connection on `Bun.serve`. Bun closes a connection that is silent for its limit, and it is
 * also silent while a handler works or a stream waits. So the limit is lifted while the server has something to do,
 * and holds while it waits for the client: `requestTimeout` for a request's body, `keepAliveTimeout` after an answer.
 */
import { KEEP_ALIVE_TIMEOUT, REQUEST_TIMEOUT } from '#config/defaults'
import type { Deployed } from '../args.ts'
import { type BunServer, endReads, timeReads } from './bun-reads.ts'

export interface IdleLimit {
  /** A request came in: the handler may take its time, the request's body may not. */
  begin(request: Request, srv: BunServer): void
  /** The answer is about to go out: after it, the client may not be silent for long. */
  end(request: Request, srv: BunServer): void
}

/** The longest limit Bun takes, in seconds. */
const LONGEST = 255
/** Milliseconds between two looks at the answers that still go out. Each look renews their limit. */
const CHECK = 2000
/**
 * Bun counts a limit in steps of 4 seconds, and Bun 1.4 starts in the middle of one: 5 seconds are the fewest that
 * always last until the next look. An answer that still goes out gets one step more. Otherwise a process that is busy
 * for a few seconds would lose its open streams: that time counts, and the next look is late.
 */
const SHORTEST = 5
const RENEWED = 12
/** Bytes a second: a body that comes slower is silence to Bun. */
const SLOWEST = 16 * 1024
/** Bytes of a body that Bun always reads at once. It takes the first MiB before the app asks for it. */
const SMALL = 512 * 1024

/** The size of a request's body by its headers. Asking for `request.body` would make a stream. */
function bodySize(request: Request): number {
  if (request.method === 'GET' || request.method === 'HEAD') return 0
  const length = request.headers.get('content-length')
  if (length !== null) return Number(length)
  return request.headers.has('transfer-encoding') ? Number.POSITIVE_INFINITY : 0
}

/**
 * The limits for the requests of one listener. `idle`: seconds a connection may be silent between two requests; 0 for
 * a Unix socket, whose peer is a local proxy that closes its own connections. `secure`: the listener speaks TLS.
 */
export function idleLimit(limits: Deployed['limits'], idle: number, secure: boolean): IdleLimit {
  const forBody = Math.min(Math.ceil((limits?.requestTimeout ?? REQUEST_TIMEOUT) / 1000), LONGEST)
  /** Requests answered since the last look. Nearly all of their answers are out by the next one. */
  let answered: Request[] = []
  /** Those whose answer still goes out: streams, and what a slow client reads. Their limit is renewed. */
  const open = new Set<Request>()
  let checks: ReturnType<typeof setInterval> | undefined

  const look = (srv: BunServer): void => {
    for (const request of answered) if (srv.requestIP(request)) open.add(request)
    answered = []
  }
  const check = (srv: BunServer): void => {
    look(srv)
    for (const request of open)
      if (srv.requestIP(request)) srv.timeout(request, Math.max(idle, RENEWED))
      else open.delete(request)
    if (open.size > 0) return
    clearInterval(checks)
    checks = undefined
  }
  return {
    begin(request, srv) {
      if (answered.length > 0) look(srv)
      const size = bodySize(request)
      const small = !secure && size <= SMALL
      // On plain HTTP Bun lifts the limit itself, when it has the whole body.
      srv.timeout(request, small && size > 0 ? forBody : 0)
      if (!small) timeReads(request, srv, forBody)
    },
    end(request, srv) {
      const size = bodySize(request)
      if (secure || size > SMALL) endReads(request)
      // The client may still send a body that nobody reads: it gets the time that takes.
      const rest = Math.min(Math.ceil(size / SLOWEST), forBody || LONGEST)
      srv.timeout(request, idle && Math.max(idle, rest))
      if (idle === 0) return
      answered.push(request)
      if (checks) return
      checks = setInterval(check, CHECK, srv)
      checks.unref()
    },
  }
}

/** `keepAliveTimeout` in whole seconds, as Bun takes it; 0: no limit. */
export function keepAliveSeconds(limits: Deployed['limits']): number {
  const seconds = Math.ceil(limits?.keepAliveTimeout ?? KEEP_ALIVE_TIMEOUT)
  if (seconds > LONGEST)
    throw new Error(`[fyrqo] Bun keepAliveTimeout must be at most ${LONGEST} seconds`)
  return seconds > 0 ? Math.max(seconds, SHORTEST) : 0
}
