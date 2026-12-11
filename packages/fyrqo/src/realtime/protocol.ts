/**
 * The realtime wire protocol: JSON frames, the same over every transport and on both runtimes.
 *
 * client → server: `{ t: 'emit', e, d }`, `{ t: 'rpc', id, m, d }`, `{ t: 'ping' }`
 * server → client: `{ t: 'hello', id, token? }` (`token`: SSE only, for its POSTs), `{ t: 'emit', e, d }`, `{ t: 'rpc', id, d }`,
 *                  `{ t: 'error', id?, problem }` (RFC 9457 body), `{ t: 'pong' }`
 */
import type { ClientFrame, Issue, Problem } from '#spec'

export { CHANNEL_TOKEN_HEADER } from '#config/defaults'

export type { ClientFrame, Problem, ServerFrame } from '#spec'

/** Channels are served under this prefix: `/_fyrqo/ch/<name>`. */
export const CHANNEL_PREFIX = '/_fyrqo/ch/'

export const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  413: 'Content Too Large',
  426: 'Upgrade Required',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
}

export function problemOf(status: number, detail?: string, errors?: Issue[]): Problem {
  return {
    type: 'about:blank',
    title: TITLES[status] ?? 'Error',
    status,
    ...(detail !== undefined ? { detail } : {}),
    ...(errors ? { errors } : {}),
  }
}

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
