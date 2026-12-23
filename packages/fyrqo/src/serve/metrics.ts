/**
 * `server.metrics` (RFC 0018): request counts, a duration histogram and in-flight requests, in the Prometheus text
 * format. Labels are bounded (a fixed set of methods, the app's route patterns, the status code), so memory stays
 * flat whatever the traffic. `fyrqo-server` writes the same text.
 */
import { ISR_STATES, METRICS_BUCKETS } from '#config/defaults'
import { linesLost } from './log.ts'

const STATES: ReadonlySet<string> = new Set(ISR_STATES)
const isrState = (s: string): s is (typeof ISR_STATES)[number] => STATES.has(s)

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** What the server has counted so far. */
export interface MetricsSnapshot {
  buckets: readonly number[]
  /** Requests at or under each bucket (cumulative, as Prometheus counts them). */
  cumulative: number[]
  sum: number
  total: number
  /** `route`: the matched route's pattern, '' when none matched. */
  requests: { method: string; route: string; status: number; n: number }[]
  isr: { state: string; n: number }[]
}

/** What the server counts, and the text a scraper reads. */
export class Metrics {
  /** `method status route` → requests (the route last: a pattern may hold a space). */
  private readonly counts = new Map<string, number>()
  /** Requests at or under each bucket's seconds (cumulative), then all of them. */
  private readonly hist: number[]
  private sum = 0
  private total = 0
  /** ISR answers by `x-fyrqo-cache` state. */
  private readonly isr = new Map<string, number>()

  constructor(private readonly buckets: readonly number[] = METRICS_BUCKETS) {
    this.hist = buckets.map(() => 0)
  }

  /** Counts a finished request; `route` is the matched route's pattern, '' when none matched. */
  observe(
    method: string,
    route: string,
    status: number,
    seconds: number,
    cache: string | null,
  ): void {
    if (cache && isrState(cache)) this.isr.set(cache, (this.isr.get(cache) ?? 0) + 1)
    const key = `${METHODS.has(method) ? method : 'OTHER'} ${status} ${route}`
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1)
    for (const [i, le] of this.buckets.entries())
      if (seconds <= le) this.hist[i] = (this.hist[i] ?? 0) + 1
    this.sum += seconds
    this.total++
  }

  /** The counts as they are now, for the OTLP exporter. */
  snapshot(): MetricsSnapshot {
    return {
      buckets: this.buckets,
      cumulative: [...this.hist],
      sum: this.sum,
      total: this.total,
      requests: [...this.counts].map(([key, n]) => {
        const { method, status, route } = parts(key)
        return { method, route, status: Number(status), n }
      }),
      isr: ISR_STATES.map((state) => ({ state, n: this.isr.get(state) ?? 0 })),
    }
  }

  /** The Prometheus text exposition (version 0.0.4). `spansDropped` is for a server with telemetry. */
  text(inflight: number, spansDropped?: number): string {
    const lines = [
      '# HELP fyrqo_requests_total Requests answered, by method, route and status.',
      '# TYPE fyrqo_requests_total counter',
    ]
    for (const [key, n] of [...this.counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const { method, status, route } = parts(key)
      lines.push(
        `fyrqo_requests_total{method="${method}",route="${label(route)}",status="${status}"} ${n}`,
      )
    }
    lines.push(
      '# HELP fyrqo_request_duration_seconds Time to answer a request.',
      '# TYPE fyrqo_request_duration_seconds histogram',
    )
    for (const [i, le] of this.buckets.entries())
      lines.push(`fyrqo_request_duration_seconds_bucket{le="${le}"} ${this.hist[i] ?? 0}`)
    lines.push(
      `fyrqo_request_duration_seconds_bucket{le="+Inf"} ${this.total}`,
      `fyrqo_request_duration_seconds_sum ${Number(this.sum.toFixed(6))}`,
      `fyrqo_request_duration_seconds_count ${this.total}`,
      '# HELP fyrqo_requests_in_flight Requests being answered now.',
      '# TYPE fyrqo_requests_in_flight gauge',
      `fyrqo_requests_in_flight ${inflight}`,
      '# HELP fyrqo_isr_total Pages with `revalidate` answered, by cache state.',
      '# TYPE fyrqo_isr_total counter',
    )
    for (const state of ISR_STATES)
      lines.push(`fyrqo_isr_total{state="${state}"} ${this.isr.get(state) ?? 0}`)
    lines.push(
      '# HELP fyrqo_log_lines_lost_total Log lines the process could not write.',
      '# TYPE fyrqo_log_lines_lost_total counter',
      `fyrqo_log_lines_lost_total ${linesLost()}`,
    )
    if (spansDropped !== undefined)
      lines.push(
        '# HELP fyrqo_telemetry_spans_dropped_total Spans that never reached the collector.',
        '# TYPE fyrqo_telemetry_spans_dropped_total counter',
        `fyrqo_telemetry_spans_dropped_total ${spansDropped}`,
      )
    return `${lines.join('\n')}\n`
  }
}

/** A counts key's method, status and route. */
function parts(key: string): { method: string; status: string; route: string } {
  const a = key.indexOf(' ')
  const b = key.indexOf(' ', a + 1)
  return { method: key.slice(0, a), status: key.slice(a + 1, b), route: key.slice(b + 1) }
}

/** A label value in the text format: backslashes, quotes and line breaks escaped. */
function label(value: string): string {
  return value.replace(/[\\"\n]/g, (c) => (c === '\n' ? '\\n' : `\\${c}`))
}
