/**
 * What the server learns from the app behind it (RFC 0029): the matched route, for the metrics, spans and logs, and
 * the request's phases, for `Server-Timing` and the slow-request log. The app sends both in headers between Fyrqo's
 * own parts, which the server removes. `fyrqo-server` does the same in `observe.rs`.
 */
import { ROUTE_HEADER, TIMING_HEADER } from '#config/defaults'
import { sameSecret } from '#config/text'
import { type Phase, phasesOf, withTotal } from '#config/timing'
import type { Profile } from './profile.ts'

/** Whether this request gets `Server-Timing`: `profile` on, and the request carries its token (in `dev`, none set). */
export function timingAllowed(profile: Profile | null, request: Request): boolean {
  if (!profile?.timing) return false
  if (!profile.token) return true
  return sameSecret(request.headers.get('authorization') ?? '', `Bearer ${profile.token}`)
}

/** What the app said of a request, read off its response, which goes on without it. */
export interface Told {
  response: Response
  /** The matched route's pattern; '' when none matched. */
  route: string
  /** The phases as `Server-Timing` entries; '' when not measured. */
  entries: string
}

/** The route and phases on `response`, and the response without them: the client never sees either header. */
export function told(response: Response): Told | undefined {
  const route = response.headers.get(ROUTE_HEADER)
  const entries = response.headers.get(TIMING_HEADER)
  if (route === null && entries === null) return undefined
  let out = response
  try {
    out.headers.delete(ROUTE_HEADER)
    out.headers.delete(TIMING_HEADER)
  } catch {
    // Immutable headers (a fetched response passed on): a copy without them.
    out = new Response(response.body, response)
    out.headers.delete(ROUTE_HEADER)
    out.headers.delete(TIMING_HEADER)
  }
  return { response: out, route: route ?? '', entries: entries ?? '' }
}

/** `response` with `Server-Timing`: the app's phases and the server's `total` (appended to the app's own entries). */
export function withServerTiming(response: Response, entries: string, totalMs: number): Response {
  const value = withTotal(entries, totalMs)
  try {
    response.headers.append('server-timing', value)
    return response
  } catch {
    const copy = new Response(response.body, response)
    copy.headers.append('server-timing', value)
    return copy
  }
}

/** One slow request, as the slow-request log writes it (one JSON line, `{"slow":{…}}`). */
export interface SlowEntry {
  time: string
  id: string | undefined
  method: string
  /** The path and query, the query's secrets redacted as in the access log. */
  path: string
  route?: string
  status: number
  ms: number
  phases: Partial<Record<Phase, number>>
  runtime: 'js'
}

/** The slow-request log line for a request past `profile.slow`. */
export function slowEntry(
  facts: Omit<SlowEntry, 'time' | 'phases' | 'route' | 'runtime' | 'ms'>,
  route: string,
  entries: string,
  totalMs: number,
): SlowEntry {
  return {
    time: new Date().toISOString(),
    id: facts.id,
    method: facts.method,
    path: facts.path,
    ...(route ? { route } : {}),
    status: facts.status,
    ms: Math.round(totalMs * 10) / 10,
    phases: phasesOf(entries),
    runtime: 'js',
  }
}
