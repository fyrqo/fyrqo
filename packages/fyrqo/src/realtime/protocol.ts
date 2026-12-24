/**
 * The realtime wire protocol: JSON frames, the same over every transport and on both runtimes.
 *
 * client → server: `{ t: 'emit', e, d }`, `{ t: 'rpc', id, m, d }`, `{ t: 'ping' }`
 * server → client: `{ t: 'hello', id, token?, heartbeat? }` (SSE only: `token` for its POSTs, and how often the stream
 *                  says something), `{ t: 'emit', e, d }`, `{ t: 'rpc', id, d }`, `{ t: 'error', id?, problem }`
 *                  (RFC 9457 body), `{ t: 'pong' }`. An `error` with `end: true` is the last one: the server closes the
 *                  connection for that reason, and the client does not ask again before its next navigation
 */
import { statusTitle } from '#config/http'
import type { HttpError } from '#router/answers'
import type { ClientFrame, Issue, Problem, ServerFrame } from '#spec'

export const webTransportHost = Symbol('fyrqo.webtransport')
export { CHANNEL_PREFIX, CHANNEL_TOKEN_HEADER } from '#config/defaults'

export type { ClientFrame, Problem, ServerFrame } from '#spec'

/** A ping as `connect()` sends it. A server answers it at once, also while a handler works. */
export const PING = '{"t":"ping"}'
export const PONG = '{"t":"pong"}'

export function problemOf(status: number, detail?: string, errors?: Issue[]): Problem {
  return {
    type: 'about:blank',
    title: statusTitle(status),
    status,
    ...(detail !== undefined ? { detail } : {}),
    ...(errors ? { errors } : {}),
  }
}

/** The last frame of a connection that the app closes (`conn.close(error(401))`). */
export const closing = (why: HttpError): ServerFrame => ({
  t: 'error',
  problem: problemOf(why.status, why.message),
  end: true,
})

/** What a frame closes connections for, if it does. */
export const closes = (frame: ServerFrame): Problem | undefined =>
  frame.t === 'error' && frame.end ? frame.problem : undefined

/** Parses a client frame; `null` when it is not one. */
export function parseFrame(text: string): ClientFrame | null {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const f = v as Record<string, unknown>
  if (f.t === 'ping') return { t: 'ping' }
  if (f.t === 'emit' && typeof f.e === 'string') return { t: 'emit', e: f.e, d: f.d }
  if (
    f.t === 'rpc' &&
    typeof f.m === 'string' &&
    typeof f.id === 'number' &&
    Number.isInteger(f.id)
  )
    return { t: 'rpc', id: f.id, m: f.m, d: f.d }
  return null
}
