/**
 * Channels on the TS runtime: `src/channels/<name>.ts` modules served at `/_fyrqo/ch/<name>`
 * over WebSocket, or Server-Sent Events plus POST where WebSockets aren't available. Rooms,
 * broadcast and presence live in an in-memory hub per process; with `drivers.pubsub`, rooms and
 * broadcasts reach the hubs of the other instances too (`./relay.ts`).
 */

import { CHANNEL_TOKEN_BYTES, REALTIME_MAX_QUEUED_BYTES } from '#config/defaults'
import { problemJson } from '#config/http'
import { randomHex, sameSecret } from '#config/text'
import type { PubSub } from '#data'
import { dataOf, unlessError, wrongStatus } from '#router/answers'
import type { RealtimeOptions } from '#spec'
import { comparison } from './check.ts'
import type { Visitor } from './limits.ts'
import type { ChannelModule } from './module.ts'
import {
  CHANNEL_TOKEN_HEADER,
  type ClientFrame,
  PING,
  PONG,
  type Problem,
  problemOf,
  webTransportHost,
} from './protocol.ts'
import { pubsubRelay } from './relay.ts'
import { type ChannelReport, Hub, isHttp, Session, type SessionOptions } from './session.ts'
import type { Way } from './way.ts'

export type { RealtimeOptions } from '#spec'
export type { ChannelModule, Conn } from './module.ts'
export { type ChannelReport, Hub, type Relay, Session, type SessionOptions } from './session.ts'

const hubs = new Map<string, Hub>()
/** The pub/sub subscription of each channel's hub, by channel name. */
const subscriptions = new Map<string, () => void>()

/** Why a connection that sends faster than its handlers work is closed, or its POST refused. */
const TOO_MANY = 'Too many messages waiting'

/** What the WebSocket of a connection says that the app has closed. The frame before it has the problem. */
export const REFUSED = 'Refused'

/** The room a connection asked for (`connect(name, { room })`), never proof of membership. */
export const ROOM_PARAM = 'room'

interface OpenOptions extends SessionOptions {
  /** An SSE session, whose stream says something this often (ms). It gets a token for its POSTs. */
  heartbeat?: number | undefined
  /** The request's: aborted when the visitor leaves. */
  signal?: AbortSignal
}

const CLOSED = 'Connection closed before upgrade'

/** The answer to a connection past the channel's limit. */
function tooMany(problem: Problem): Response {
  const refused = problemJson(problem, problem.status)
  refused.headers.set('retry-after', String(problem.retryAfter))
  return refused
}

/**
 * @internal Opens a session: joins only `conn:<id>`, then runs `join`; an HTTP error or a
 * `Response` it throws or returns refuses the connection.
 */
export async function open(
  name: string,
  mod: ChannelModule,
  locals: Record<string, unknown>,
  url: URL,
  platform: unknown,
  hub: Hub = hubFor(name),
  options: OpenOptions = {},
): Promise<Session | Response> {
  const { heartbeat, signal, visitor } = options
  if (signal?.aborted) return problemResponse(503, CLOSED)
  const full = hub.counts.full(mod, visitor)
  if (full) return tooMany(full)
  const id = crypto.randomUUID()
  const s = new Session(id, hub, mod, locals, url, platform, options)
  if (heartbeat) s.token = randomHex(CHANNEL_TOKEN_BYTES)
  hub.add(s)
  hub.join(s, `conn:${id}`)
  s.send(s.token && heartbeat ? { t: 'hello', id, token: s.token, heartbeat } : { t: 'hello', id })
  s.joining = true
  // Nobody reaches a visitor who has left. `join` goes on, for it may have told the app of them already.
  const abort = () => void hub.close(s)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    dataOf(unlessError(await mod.join?.(s.conn())))
  } catch (e) {
    hub.remove(s)
    if (e instanceof Response) return e
    if (isHttp(e)) return refused(s, e, problemOf(e.status, e.message))
    s.report(e, 'join')
    return problemJson(problemOf(500), 500)
  } finally {
    s.joining = false
    signal?.removeEventListener('abort', abort)
  }
  if (!s.closed) return s
  await s.leave()
  // Closed by the app, it is refused as by an error of `join`.
  return s.refusal ? refused(s, s.refusal, s.refusal) : problemResponse(503, CLOSED)
}

/** The answer to a connection that `join` refused with `why`: `problem`, unless `why` can answer nothing. */
function refused(s: Session, why: { status: number }, problem: Problem): Response {
  const wrong = wrongStatus(why)
  if (!wrong) return problemJson(problem, problem.status)
  s.report(wrong, 'join')
  return problemJson(problemOf(500), 500)
}

/** A WebSocket's message gets its turn, or ends the connection when too many wait already. */
export async function receiveOr(
  close: (code: number, reason: string) => void,
  s: Session,
  data: unknown,
  max: number,
): Promise<void> {
  const text = typeof data === 'string' ? data : ''
  // Answered while a handler works, too: the client takes no answer for a connection that died.
  if (text === PING) return s.write(PONG)
  if (s.takes([text])) return s.receive(text, max)
  const left = s.hub.close(s)
  close(1008, TOO_MANY)
  await left
}

/** The process's hub of channel `name`, relayed through `pubsub` when the app has one. */
export function hubFor(name: string, pubsub?: () => PubSub | undefined): Hub {
  const known = hubs.get(name)
  if (known) return known
  const ps = pubsub?.()
  let hub: Hub
  if (ps) {
    const made = pubsubRelay(ps, name, (room, text) => hub.deliver(room, text))
    hub = new Hub(made.relay)
    subscriptions.set(name, made.stop)
  } else hub = new Hub()
  hubs.set(name, hub)
  return hub
}

/** A WebSocket-like socket a host hands over after an upgrade. */
export interface UpgradedSocket extends Way {
  send(text: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'message', fn: (e: { data: unknown }) => void): void
  addEventListener(type: 'close', fn: () => void): void
}

/** Host hook: `platform.upgradeWebSocket(request)` (Bun, Deno, Node through @fyrqo/serve). */
export type UpgradeWebSocket = (
  request: Request,
  options?: { maxMessageBytes?: number },
) => { socket: UpgradedSocket; response: Response }

export interface ChannelRequest {
  name: string
  mod: ChannelModule
  request: Request
  url: URL
  locals: Record<string, unknown>
  /** `ctx.platform` of the request (whatever the host passed); handlers see it as `conn.platform`. */
  platform?: unknown
  /** Whom the channel's limits count the visitor as (`visitorOf`). */
  visitor?: Visitor | undefined
  /** Keeps the channel's functions alive when their visitor has left, on a host that ends a request with that. */
  waitUntil?: (task: Promise<unknown>) => void
  /** Hears of the unexpected errors of the channel's functions. Default: the log. */
  report?: ChannelReport
  /** Compares replies and events with the contract (`api.validateResponses`). */
  check?: boolean
  upgrade?: UpgradeWebSocket | undefined
  /** The hub to use instead of this process's one for the channel (a Durable Object's). */
  hub?: Hub
  /** The app's broker (`drivers.pubsub`): the process's hub reaches the other instances through it. */
  pubsub?: () => PubSub | undefined
  /**
   * Takes the server end of a `WebSocketPair` in place of `upgrade`: the Durable Object host
   * accepts it for hibernation and delivers its messages itself.
   */
  hibernate?: (socket: UpgradedSocket, session: Session) => void
  options?: RealtimeOptions
  defaults: { heartbeat: number; maxMessageBytes: number; transports: readonly string[] }
}

/** @internal */
export const problemResponse = (status: number, detail: string): Response =>
  problemJson(problemOf(status, detail), status)

/** Opens the session a request asks for, in the hub it brings (a Durable Object's), else in the process's. */
function openFor(
  r: ChannelRequest,
  maxQueued: number,
  heartbeat?: number,
): Promise<Session | Response> {
  const { name, mod, locals, url, platform, report, visitor } = r
  const { signal } = r.request
  const hub = r.hub ?? hubFor(name, r.pubsub)
  const compared = comparison(r.check, name, mod.contract)
  const options = {
    maxQueued,
    heartbeat,
    report,
    comparison: compared,
    visitor,
    signal,
    keep: r.waitUntil,
  }
  const opening = open(name, mod, locals, url, platform, hub, options)
  r.waitUntil?.(opening)
  return opening
}

/** The client of `s` has left. */
function gone(r: ChannelRequest, s: Session): void {
  const left = s.left()
  r.waitUntil?.(left)
}

/** What makes the two ends of a WebSocket on Workers. */
const socketPair = () =>
  (globalThis as { WebSocketPair?: new () => { 0: unknown; 1: UpgradedSocket } }).WebSocketPair

/**
 * What gives a session its WebSocket: the room's Durable Object or the host, if one of them can. The isolate of a
 * Worker cannot: a socket belongs to the request that opened it there, and what another visitor sends fails on it.
 */
function socketFor(
  r: ChannelRequest,
  max: number,
  maxQueued: number,
): ((s: Session) => Response) | undefined {
  const { hibernate, upgrade } = r
  const Pair = hibernate && socketPair()
  if (Pair)
    return (s) => {
      const { 0: webSocket, 1: socket } = new Pair()
      hibernate(socket, s)
      return new Response(null, { status: 101, webSocket } as ResponseInit)
    }
  if (!upgrade) return undefined
  return (s) => {
    const { socket, response } = upgrade(r.request, { maxMessageBytes: max })
    const close = (code: number, reason: string): void => socket.close(code, reason)
    socket.addEventListener('message', (e) => void receiveOr(close, s, e.data, max))
    socket.addEventListener('close', () => gone(r, s))
    s.hangUp = () => (s.refusal ? close(1008, REFUSED) : close(1001, 'Going away'))
    s.attach((text) => {
      // Known on hosts that report what is still unsent.
      if ((socket.bufferedAmount ?? 0) > maxQueued) {
        s.behind()
        socket.close(1013, 'Too far behind')
        return
      }
      try {
        socket.send(text)
      } catch {
        gone(r, s)
        socket.close()
      }
    }, socket)
    return response
  }
}

async function upgradeChannel(
  r: ChannelRequest,
  max: number,
  maxQueued: number,
): Promise<Response> {
  const take = socketFor(r, max, maxQueued)
  if (!take) return problemResponse(426, 'This host cannot upgrade to WebSocket; use SSE')
  const s = await openFor(r, maxQueued)
  if (s instanceof Response) return s
  try {
    return take(s)
  } catch {
    await s.hub.close(s)
    return problemResponse(400, 'WebSocket upgrade failed')
  }
}

/** Serves one channel request: a WebTransport stream, a WebSocket upgrade, an SSE stream, or a POSTed frame. */
export async function serveChannel(r: ChannelRequest): Promise<Response> {
  const transports = r.options?.transports ?? r.defaults.transports
  const max = r.options?.maxMessageBytes ?? r.defaults.maxMessageBytes
  const heartbeat = r.options?.heartbeat ?? r.defaults.heartbeat
  const maxQueued = r.options?.maxQueuedBytes ?? REALTIME_MAX_QUEUED_BYTES
  const method = r.request.method
  // A frame for an SSE session, from the client that opened it: the session's id is no secret
  // (handlers may share `conn.id`), its token is (only that client got it, in `hello`).
  if (method === 'POST') {
    if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
    const sid = r.url.searchParams.get('sid') ?? ''
    const s = (r.hub ?? hubs.get(r.name))?.sessions.get(sid)
    const token = r.request.headers.get(CHANNEL_TOKEN_HEADER) ?? ''
    if (!s?.token || !sameSecret(token, s.token)) return problemResponse(404, 'Unknown session')
    const lines = (await r.request.text()).split('\n').filter((line) => line.trim())
    if (!s.takes(lines)) return problemResponse(429, TOO_MANY)
    const work = Promise.all(lines.map((line) => s.receive(line, max)))
    r.waitUntil?.(work)
    return new Response(null, { status: 204 })
  }
  if (method !== 'GET')
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, POST' } })
  if (r.platform && typeof r.platform === 'object' && webTransportHost in r.platform) {
    if (!transports.includes('webtransport'))
      return problemResponse(400, 'WebTransport is not offered')
    const attach = r.platform[webTransportHost]
    if (typeof attach !== 'function') return problemResponse(400, 'Invalid WebTransport host')
    const opened = await openFor(r, maxQueued)
    if (opened instanceof Response) return opened
    try {
      attach(opened, max, maxQueued)
    } catch (e) {
      await opened.hub.close(opened)
      throw e
    }
    return new Response(null, { status: 204 })
  }
  const wantsWs = (r.request.headers.get('upgrade') ?? '').toLowerCase() === 'websocket'
  if (wantsWs) {
    if (!transports.includes('websocket')) return problemResponse(400, 'WebSocket is not offered')
    return upgradeChannel(r, max, maxQueued)
  }
  if (!transports.includes('sse')) return problemResponse(400, 'SSE is not offered')
  const opened = await openFor(r, maxQueued, heartbeat)
  if (opened instanceof Response) return opened
  const s = opened
  const enc = new TextEncoder()
  let timer: ReturnType<typeof setInterval> | undefined
  let drained: (() => void) | undefined
  // On Workers, outside a Durable Object, each POST is a request of its own. The host may end it before the client has
  // taken anything, so its messages don't wait for that.
  const waits = r.hub !== undefined || !socketPair()
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        s.hangUp = () => {
          clearInterval(timer)
          controller.close()
        }
        const push = (chunk: Uint8Array): void => {
          if ((controller.desiredSize ?? 0) < 0) {
            clearInterval(timer)
            controller.error(new Error('realtime: client too far behind'))
            s.behind()
            return
          }
          try {
            controller.enqueue(chunk)
          } catch {
            // The client went away.
            clearInterval(timer)
          }
        }
        const way: Way = {
          get bufferedAmount() {
            return maxQueued - (controller.desiredSize ?? maxQueued)
          },
          drained(fn) {
            drained = fn
          },
        }
        s.attach((text) => push(enc.encode(`data: ${text}\n\n`)), waits ? way : undefined)
        if (!s.closed) timer = setInterval(() => push(enc.encode(': ping\n\n')), heartbeat)
      },
      pull: () => drained?.(),
      cancel() {
        clearInterval(timer)
        gone(r, s)
      },
    },
    { highWaterMark: maxQueued, size: (chunk) => chunk?.byteLength ?? 0 },
  )
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    },
  })
}

/** The server stops: ends the connections to an app's channels. Resolves when `leave` has run for each of them. */
export async function closeChannels(channels: Record<string, ChannelModule>): Promise<void> {
  const open = Object.entries(channels).flatMap(([name, mod]) =>
    // Another app of this process may have a channel of the same name.
    [...(hubs.get(name)?.sessions.values() ?? [])].filter((s) => s.mod === mod),
  )
  await Promise.all(open.map((s) => s.dismiss()))
}

/** Test helper: drops all hubs. */
export function resetChannels(): void {
  for (const stop of subscriptions.values()) stop()
  subscriptions.clear()
  hubs.clear()
}

export type { ClientFrame }
