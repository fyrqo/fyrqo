/**
 * A request's phases (RFC 0029): what `Server-Timing` shows, and what the server's slow-request log writes. Both
 * runtimes write the same names in the same order (`SERVER_TIMING_PHASES`); `crates/fyrqo/src/timing.rs` is the
 * Rust side. Nothing here runs for a request that is not timed: no clock is read unless one was asked for.
 */
import { SERVER_TIMING_PHASES } from './defaults.ts'

/** One phase's name, `total` included. */
export type Phase = (typeof SERVER_TIMING_PHASES)[number]

/** What a Fyrqo server asks of the app behind it, per request (between Fyrqo's own parts). */
export interface Observe {
  /** Put the matched route's pattern in `ROUTE_HEADER`. */
  route: boolean
  /** Measure the phases into `TIMING_HEADER`. */
  timing: boolean
}

/** `platform.observe`, when the host is a Fyrqo server that set it; `undefined` otherwise. */
export function observeOf(platform: unknown): Observe | undefined {
  if (typeof platform !== 'object' || platform === null || !('observe' in platform))
    return undefined
  const o: unknown = platform.observe
  if (typeof o !== 'object' || o === null) return undefined
  return {
    route: 'route' in o && o.route === true,
    timing: 'timing' in o && o.timing === true,
  }
}

/** Milliseconds as both runtimes write them: to a tenth. */
const ms = (n: number): number => Math.round(n * 10) / 10

/** `"…"` for a `desc`: a quoted string of `Server-Timing`, its quotes and backslashes escaped. */
const quoted = (s: string): string => `"${s.replace(/["\\]/g, (c) => `\\${c}`)}"`

/** The phases of one request, in milliseconds, as they run. */
export class Timing {
  /** By the phase's place in `SERVER_TIMING_PHASES`; a phase that did not run has none. */
  private readonly spent: (number | undefined)[] = []
  readonly start: number

  constructor(readonly now: () => number = () => performance.now()) {
    this.start = now()
  }

  /** Adds the time since `since` (a reading of `now`) to `phase`. */
  add(phase: Phase, since: number): void {
    const i = SERVER_TIMING_PHASES.indexOf(phase)
    this.spent[i] = (this.spent[i] ?? 0) + (this.now() - since)
  }

  /** The entries of the phases that ran, `load` with the route as its `desc`, then `total` when given. */
  entries(route: string | undefined, total?: number): string {
    const out: string[] = []
    for (const [i, name] of SERVER_TIMING_PHASES.entries()) {
      const spent = name === 'total' ? total : this.spent[i]
      if (spent === undefined) continue
      const desc = name === 'load' && route ? `;desc=${quoted(route)}` : ''
      out.push(`${name}${desc};dur=${ms(spent)}`)
    }
    return out.join(', ')
  }
}

/** `entries` with a `total` of `totalMs` added: the `Server-Timing` value a server sends. */
export function withTotal(entries: string, totalMs: number): string {
  const total = `total;dur=${ms(totalMs)}`
  return entries ? `${entries}, ${total}` : total
}

/** The durations of Fyrqo's phases in `Server-Timing` entries (others, and `total`, are skipped), in their order. */
export function phasesOf(entries: string): Partial<Record<Phase, number>> {
  const found = new Map<string, number>()
  // Quoted strings (a `desc`) emptied first: a comma or semicolon in one separates nothing.
  for (const entry of entries.replace(/"(?:[^"\\]|\\.)*"/g, '""').split(',')) {
    const [name = '', ...params] = entry.split(';').map((p) => p.trim())
    const dur = params.find((p) => p.startsWith('dur='))
    if (dur !== undefined) found.set(name, Number(dur.slice(4)))
  }
  const out: Partial<Record<Phase, number>> = {}
  for (const name of SERVER_TIMING_PHASES) {
    const v = found.get(name)
    if (name !== 'total' && v !== undefined && Number.isFinite(v)) out[name] = v
  }
  return out
}
