/**
 * What the workers of one machine have counted, added up (RFC 0026): a scrape reaches one of them and is answered for
 * all. The main process adds, because it outlives them: what a worker counted before it ended stays in the sum, so no
 * counter goes back when another takes its place.
 */
import { isRecord } from '#config/guards'

/** Numbers by name. All of them only grow, but for `IN_FLIGHT` and those under `GAUGE`. */
export type Counts = Record<string, number>

/** The requests that are answered now. A worker that has ended has none. */
export const IN_FLIGHT = 'in flight'

/** Spans that never reached the collector. */
export const SPANS_DROPPED = 'spans dropped'

/** Names that begin so are what a worker has now: they go with it. */
export const GAUGE = 'now '
/** Names that begin so are times: the sum of several workers has the latest one. */
export const LATEST = 'latest '

/** The counts in a message of another worker. */
export function readCounts(text: string): Counts {
  const told: unknown = JSON.parse(text)
  const counts: Counts = {}
  if (isRecord(told))
    for (const [name, n] of Object.entries(told)) if (typeof n === 'number') counts[name] = n
  return counts
}

export function addCounts(sum: Counts, counts: Counts): void {
  for (const [name, n] of Object.entries(counts))
    sum[name] = name.startsWith(LATEST) ? Math.max(sum[name] ?? 0, n) : (sum[name] ?? 0) + n
}

/** The main process's side: what each worker `P` said last, and what those that have ended leave. */
export class Tally<P> {
  private readonly ended: Counts = {}
  private readonly latest = new Map<P, Counts>()

  /** `text` is what `worker` has counted by now; an empty one says nothing. */
  took(worker: P, text: string): void {
    if (text) this.latest.set(worker, readCounts(text))
  }

  gone(worker: P): void {
    const counts = this.latest.get(worker)
    if (!counts) return
    this.latest.delete(worker)
    const left = Object.entries(counts).filter(([name]) => !name.startsWith(GAUGE))
    addCounts(this.ended, { ...Object.fromEntries(left), [IN_FLIGHT]: 0 })
  }

  sum(): string {
    const all = { ...this.ended }
    for (const counts of this.latest.values()) addCounts(all, counts)
    return JSON.stringify(all)
  }
}
