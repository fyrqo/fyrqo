/**
 * What the handler tells the server in front of it (RFC 0029): the matched route (`ROUTE_HEADER`) and the request's
 * phases (`TIMING_HEADER`), when the server asks through `platform.observe`; in dev, `Server-Timing` itself, since no
 * server stands between `fyrqo dev` and the browser. The Rust runtime does the same in `crates/fyrqo/src/timing.rs`.
 */
import { ROUTE_HEADER, TIMING_HEADER } from '#config/defaults'
import { type Maybe, thenOver } from '#config/maybe'
import { type Observe, observeOf, type Phase, Timing } from '#config/timing'
import { isUpgrade } from './upgrade.ts'

/** One request's record: what was asked, the phases measured, and the route once matched. */
export interface Observed {
  asked: Observe | undefined
  dev: boolean
  timing: Timing | undefined
  route: string | undefined
}

/** By request: the routing, the renders and the endpoints of one request find its record from `ctx.request`. */
const records = new WeakMap<Request, Observed>()

/** The record for `request`, when the server asked for something or in dev; `undefined` (nothing made) otherwise. */
export function observe(request: Request, platform: unknown, dev: boolean): Observed | undefined {
  const asked = observeOf(platform)
  if (!dev && !asked?.route && !asked?.timing) return undefined
  const timing = dev || asked?.timing ? new Timing() : undefined
  const record: Observed = { asked, dev, timing, route: undefined }
  records.set(request, record)
  return record
}

/** The request's record, if it has one. */
export function observed(request: Request): Observed | undefined {
  return records.get(request)
}

/** Times the render made with `request`, for everybody, as part of the request `by` that asked for it. */
export function observeAs(request: Request, by: Request): void {
  const record = records.get(by)
  if (record) records.set(request, record)
}

/** Whether the phases of the request are measured. */
export const isTimed = (request: Request): boolean => records.get(request)?.timing !== undefined

/** `run`, its time added to `phase` when the request is timed; with no record, `run()` alone, no clock read. */
export function timed<T>(request: Request, phase: Phase, run: () => Maybe<T>): Maybe<T> {
  const timing = records.get(request)?.timing
  if (!timing) return run()
  const since = timing.now()
  // A function that throws before it returns its promise (a loader that is not `async`): its time counts too, as it
  // does on Rust, where the error is the future's value.
  return thenOver(run, () => timing.add(phase, since))
}

/** The response with what the record holds: the route and phases for the server, or in dev `Server-Timing`. */
export function withObserved(response: Response, record: Observed): Response {
  if (isUpgrade(response)) return response
  const set: [string, string, boolean][] = []
  if (record.asked?.route && record.route !== undefined)
    set.push([ROUTE_HEADER, record.route, false])
  const t = record.timing
  if (t && record.dev) set.push(['server-timing', t.entries(record.route, t.now() - t.start), true])
  else if (t) {
    const entries = t.entries(record.route)
    if (entries) set.push([TIMING_HEADER, entries, false])
  }
  if (set.length === 0) return response
  const apply = (r: Response): Response => {
    // Appended: an app's own `Server-Timing` entries stay.
    for (const [k, v, append] of set) {
      if (append) r.headers.append(k, v)
      else r.headers.set(k, v)
    }
    return r
  }
  try {
    return apply(response)
  } catch {
    // Immutable headers (a fetched response passed on): a copy takes them.
    return apply(new Response(response.body, response))
  }
}
