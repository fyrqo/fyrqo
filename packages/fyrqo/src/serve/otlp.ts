/**
 * The OTLP/HTTP exporter for `server.telemetry` (RFC 0018): spans and metrics as OTLP JSON
 * (https://opentelemetry.io/docs/specs/otlp/), posted to a collector with `fetch`. No dependency: an app that
 * wants the OpenTelemetry SDK's own exporters runs a collector next to it. `fyrqo-server` sends the same JSON.
 */

import type { TraceContext } from '#config'
import {
  OTLP_RETRY_DELAY,
  OTLP_RETRY_MAX_DELAY,
  OTLP_RETRY_STATUSES,
  OTLP_SEND_TIMEOUT,
  OTLP_TEXT,
} from '#config/defaults'
import { retryAfter } from '#config/http'
import { type JobsSnapshot, jobPoints } from './job-metrics.ts'
import type { MetricsSnapshot } from './metrics.ts'

/** The metrics of a server as they are now, since `start`. */
export interface ServerMetrics {
  snapshot: MetricsSnapshot
  inflight: number
  start: string
  /** Those of its jobs, when the app has any. */
  jobs?: JobsSnapshot | undefined
}

/** One finished server span. */
export interface ServerSpan {
  trace: TraceContext
  name: string
  /** Unix time in nanoseconds, as a decimal string (OTLP JSON writes 64-bit integers as strings). */
  start: string
  end: string
  attributes: Record<string, string | number>
  /** 500 and over: the span's status is ERROR. */
  error: boolean
}

export interface ExporterOptions {
  endpoint: string
  /** What names this process on everything it sends (`resourceOf`). */
  resource: Record<string, string>
  headers: Record<string, string>
  fetch: typeof fetch
  /** `telemetry.interval`: milliseconds between sends. */
  interval: number
  /** `telemetry.batch`: spans per request to the collector. */
  batch: number
  /** `telemetry.queue`: spans held while the collector is slow or away; past it the oldest go. */
  queue: number
  /** Where `fyrqo.requests.in_flight` is read when metrics are sent. */
  metrics: (() => ServerMetrics | Promise<ServerMetrics>) | undefined
}

/**
 * What names a process of the service `name` on everything it sends, with the `given` attributes
 * (`OTEL_RESOURCE_ATTRIBUTES`). `service.instance.id` keeps the metrics of two processes apart: under one name each
 * send would replace the other's. A given one is that of the machine, so each of several workers adds its number.
 */
export function resourceOf(
  name: string,
  given: Record<string, string>,
  worker?: number,
): Record<string, string> {
  const { 'service.name': _, 'service.instance.id': id, ...others } = given
  return {
    'service.name': name,
    'service.instance.id': id ? (worker ? `${id}-${worker}` : id) : crypto.randomUUID(),
    ...others,
    'telemetry.sdk.name': 'fyrqo',
    'telemetry.sdk.language': 'webjs',
  }
}

/** Now as Unix nanoseconds, a decimal string. */
export function nowNanos(): string {
  const ms = performance.timeOrigin + performance.now()
  return (BigInt(Math.floor(ms)) * 1_000_000n + BigInt(Math.round((ms % 1) * 1e6))).toString()
}

type Attribute = { key: string; value: { stringValue: string } | { intValue: string } }

const attributes = (a: Record<string, string | number>): Attribute[] =>
  Object.entries(a).map(([key, v]) =>
    typeof v === 'number'
      ? { key, value: { intValue: String(Math.trunc(v)) } }
      : { key, value: { stringValue: v } },
  )

/**
 * The spans that wait, oldest first. Losing the oldest moves a mark: `shift()` on an array moves every span behind it,
 * which in a long queue would cost each request more than its answer.
 */
class SpanQueue {
  private spans: ServerSpan[] = []
  private first = 0

  get length(): number {
    return this.spans.length - this.first
  }

  /** Adds `span`; past `max` the oldest goes, and it says so. */
  push(span: ServerSpan, max: number): boolean {
    this.spans.push(span)
    if (this.length <= max) return false
    this.skip(1)
    return true
  }

  /** The `n` oldest, taken out. */
  take(n: number): ServerSpan[] {
    const taken = this.spans.slice(this.first, this.first + n)
    this.skip(taken.length)
    return taken
  }

  /** Puts back what was taken, up to `max`: how many of the oldest did not fit. */
  restore(taken: ServerSpan[], max: number): number {
    const lost = Math.min(taken.length, Math.max(0, taken.length + this.length - max))
    this.spans = taken.slice(lost).concat(this.spans.slice(this.first))
    this.first = 0
    return lost
  }

  private skip(n: number): void {
    this.first += n
    // Lets go of the spans before the mark, a quarter of the queue at a time.
    if (this.first * 4 < this.spans.length) return
    this.spans = this.spans.slice(this.first)
    this.first = 0
  }
}

/**
 * What came of one post: the collector has it, it refused it (sending it again would not help), it is too large in one
 * piece, or try again later.
 */
type Outcome = 'taken' | 'refused' | 'large' | 'retry'

/**
 * Buffers spans and sends them, and the metrics: when a batch is full, every `interval`, and once more at a stop. One
 * send at a time. After one that failed, nothing is sent until its pause is over (OTLP/HTTP: `Retry-After`, else
 * exponential backoff with jitter), so a collector that is away costs a request no more than one that is there.
 */
export class Exporter {
  private readonly queue = new SpanQueue()
  /** Spans per request: `batch`, or fewer once that was too large for the collector. */
  private size: number
  /** Spans that never reached the collector: past the queue's limit, refused, or left at the stop. */
  dropped = 0
  private sending: Promise<void> | undefined
  /** The send that waits for the one that runs; whoever asks for one meanwhile shares it. */
  private waiting: Promise<void> | undefined
  /** Until when (`performance.now()`) nothing is sent, and how many posts failed in a row. */
  private pausedUntil = 0
  private failures = 0
  /** The paths whose last post failed: a failure is said once, not on every send. */
  private readonly failing = new Set<string>()
  /** Ends the post that runs now, and the spans in it. */
  private abort: ((why: string) => void) | undefined
  private posting = 0
  /** The server stops: this send is the last one, and once the stop is over nothing is sent any more. */
  private last = false
  private over = false
  private readonly timer: ReturnType<typeof setInterval>
  private readonly url: string

  constructor(private readonly o: ExporterOptions) {
    this.url = o.endpoint.replace(/\/+$/, '')
    this.size = o.batch
    this.timer = setInterval(() => void this.flush(), o.interval)
    // The sends never keep the process alive on their own (Deno's timers are numbers).
    const timer: unknown = this.timer
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) this.timer.unref()
  }

  private resource() {
    return { attributes: attributes(this.o.resource) }
  }

  /** Adds a finished span; the oldest go when the queue is full. A full batch is sent, unless a send runs or waits. */
  record(span: ServerSpan): void {
    if (!span.trace.sampled) return
    for (const [key, value] of Object.entries(span.attributes))
      if (typeof value === 'string' && value.length > OTLP_TEXT)
        span.attributes[key] = value.slice(0, OTLP_TEXT)
    if (this.queue.push(span, this.o.queue)) this.dropped++
    if (this.queue.length >= this.size && !this.sending && performance.now() >= this.pausedUntil)
      void this.start(false)
  }

  /** The OTLP JSON for `spans`. */
  tracesBody(spans: ServerSpan[]): unknown {
    return {
      resourceSpans: [
        {
          resource: this.resource(),
          scopeSpans: [
            {
              scope: { name: 'fyrqo' },
              spans: spans.map((s) => ({
                traceId: s.trace.traceId,
                spanId: s.trace.spanId,
                ...(s.trace.parentId ? { parentSpanId: s.trace.parentId } : {}),
                name: s.name,
                kind: 2,
                startTimeUnixNano: s.start,
                endTimeUnixNano: s.end,
                attributes: attributes(s.attributes),
                status: s.error ? { code: 2 } : {},
              })),
            },
          ],
        },
      ],
    }
  }

  /** The OTLP JSON for the metrics as they are now (cumulative, from `start`). */
  metricsBody(m: ServerMetrics): unknown {
    const now = nowNanos()
    const at = { startTimeUnixNano: m.start, timeUnixNano: now }
    const { snapshot: s } = m
    // OTLP buckets count each range on its own; Prometheus' (kept here) count everything at or under.
    const perBucket = s.cumulative.map((n, i) => n - (i > 0 ? (s.cumulative[i - 1] ?? 0) : 0))
    const counted = s.cumulative.at(-1) ?? 0
    return {
      resourceMetrics: [
        {
          resource: this.resource(),
          scopeMetrics: [
            {
              scope: { name: 'fyrqo' },
              metrics: [
                {
                  name: 'fyrqo.requests',
                  description: 'Requests answered, by method, route and status.',
                  unit: '{request}',
                  sum: {
                    aggregationTemporality: 2,
                    isMonotonic: true,
                    dataPoints: s.requests.map((r) => ({
                      ...at,
                      asInt: String(r.n),
                      attributes: attributes({
                        'http.request.method': r.method,
                        // OpenTelemetry's HTTP conventions: `http.route` only when a route matched.
                        ...(r.route ? { 'http.route': r.route } : {}),
                        'http.response.status_code': r.status,
                      }),
                    })),
                  },
                },
                {
                  name: 'fyrqo.request.duration',
                  description: 'Time to answer a request.',
                  unit: 's',
                  histogram: {
                    aggregationTemporality: 2,
                    dataPoints: [
                      {
                        ...at,
                        count: String(s.total),
                        sum: s.sum,
                        bucketCounts: [...perBucket, s.total - counted].map(String),
                        explicitBounds: [...s.buckets],
                      },
                    ],
                  },
                },
                {
                  name: 'fyrqo.requests.in_flight',
                  description: 'Requests being answered now.',
                  unit: '{request}',
                  gauge: { dataPoints: [{ timeUnixNano: now, asInt: String(m.inflight) }] },
                },
                {
                  name: 'fyrqo.isr',
                  description: 'Pages with `revalidate` answered, by cache state.',
                  unit: '{response}',
                  sum: {
                    aggregationTemporality: 2,
                    isMonotonic: true,
                    dataPoints: s.isr.map((r) => ({
                      ...at,
                      asInt: String(r.n),
                      attributes: attributes({ state: r.state }),
                    })),
                  },
                },
                ...(m.jobs ? jobPoints(m.jobs, at, attributes) : []),
              ],
            },
          ],
        },
      ],
    }
  }

  /** One request to the collector. What fails is said, and how long the next try waits. `parts`: it can go in smaller ones. */
  private async post(path: string, body: unknown, parts = false): Promise<Outcome> {
    if (this.over) return 'retry'
    const url = this.url + path
    const call = new AbortController()
    this.abort = (why) => call.abort(why)
    const limit = setTimeout(
      () => call.abort(`no answer in ${OTLP_SEND_TIMEOUT} ms`),
      OTLP_SEND_TIMEOUT,
    )
    let why: unknown
    let after: string | null = null
    try {
      const res = await this.o.fetch(url, {
        method: 'POST',
        headers: { ...this.o.headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: call.signal,
      })
      // The body is read to its end so the connection can be used again.
      await res.arrayBuffer()
      if (res.ok) {
        this.failures = 0
        if (this.failing.delete(path))
          console.warn(
            `[fyrqo] telemetry: sending to ${url} works again (spans dropped so far: ${this.dropped})`,
          )
        return 'taken'
      }
      if (res.status === 413 && parts) return 'large'
      why = `${res.status} ${res.statusText}`.trim()
      if (!OTLP_RETRY_STATUSES.includes(res.status)) {
        this.failures = 0
        this.say(
          path,
          `[fyrqo] telemetry: sending to ${url} was refused (${why}): what was sent is lost`,
        )
        return 'refused'
      }
      after = res.headers.get('retry-after')
    } catch (e) {
      why = e
    } finally {
      clearTimeout(limit)
      this.abort = undefined
    }
    const grown = Math.min(OTLP_RETRY_MAX_DELAY, OTLP_RETRY_DELAY * 2 ** this.failures++)
    // `Retry-After: 0` too: a collector that fails is never asked again at once.
    const pause = retryAfter(after) || (grown * (1 + Math.random())) / 2
    this.pausedUntil = performance.now() + pause
    const next = this.last ? '' : `, trying again in ${Math.ceil(pause / 1000)} s`
    this.say(path, `[fyrqo] telemetry: sending to ${url} failed${next}:`, why)
    return 'retry'
  }

  private say(path: string, ...line: unknown[]): void {
    if (this.failing.has(path)) return
    this.failing.add(path)
    console.error(...line)
  }

  /** Sends what is queued now and, `withMetrics`, the metrics. What comes meanwhile waits for the next send. */
  private async send(withMetrics: boolean): Promise<void> {
    if (performance.now() < this.pausedUntil) return
    for (let left = this.queue.length; left > 0 && this.queue.length > 0; ) {
      const batch = this.queue.take(Math.min(left, this.size))
      this.posting = batch.length
      const outcome = await this.post('/v1/traces', this.tracesBody(batch), batch.length > 1)
      this.posting = 0
      if (outcome === 'refused') this.dropped += batch.length
      if (outcome === 'large' || outcome === 'retry')
        this.dropped += this.queue.restore(batch, this.o.queue)
      if (outcome === 'retry') return
      if (outcome === 'large') {
        this.size = Math.ceil(batch.length / 2)
        console.warn(
          `[fyrqo] telemetry: ${batch.length} spans in one request are too large for the collector (413): sending at most ${this.size}`,
        )
      } else left -= batch.length
    }
    const m = withMetrics ? await this.counts() : undefined
    if (m) await this.post('/v1/metrics', this.metricsBody(m))
  }

  /** What has been counted. Where that can't be read, the spans still go out, and the process goes on. */
  private async counts(): Promise<
    Awaited<ReturnType<NonNullable<ExporterOptions['metrics']>>> | undefined
  > {
    try {
      return await this.o.metrics?.()
    } catch (e) {
      this.say('/v1/metrics', '[fyrqo] telemetry: the metrics could not be read:', e)
      return undefined
    }
  }

  private start(withMetrics: boolean): Promise<void> {
    this.sending = this.send(withMetrics).finally(() => {
      this.sending = undefined
    })
    return this.sending
  }

  /** Sends what is queued and the metrics, after the send that runs now. In a pause nothing is sent. */
  flush(): Promise<void> {
    if (!this.sending) return this.start(true)
    this.waiting ??= this.sending.then(() => {
      this.waiting = undefined
      return this.flush()
    })
    return this.waiting
  }

  /**
   * The last send: what is queued and the metrics, once, even in a pause. It takes at most `ms`, and with 0 nothing is
   * sent; the spans left then are dropped.
   */
  async stop(ms: number): Promise<void> {
    clearInterval(this.timer)
    this.last = true
    if (ms > 0) {
      let limit: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => {
        limit = setTimeout(resolve, ms)
      })
      const everything = async (): Promise<void> => {
        await this.sending
        this.pausedUntil = 0
        await this.flush()
      }
      await Promise.race([everything(), late])
      clearTimeout(limit)
    }
    this.over = true
    const left = this.queue.take(this.queue.length).length + this.posting
    this.abort?.('no answer before the server stopped')
    if (left === 0) return
    this.dropped += left
    console.error(`[fyrqo] telemetry: spans not sent before the stop: ${left}`)
  }
}

/**
 * `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_RESOURCE_ATTRIBUTES`: `k=v,k2=v2`, values percent-encoded, as the
 * OpenTelemetry specification writes them.
 */
export function otelPairs(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of (value ?? '').split(',')) {
    const at = pair.indexOf('=')
    if (at <= 0) continue
    const key = pair.slice(0, at).trim()
    const raw = pair.slice(at + 1).trim()
    try {
      out[key] = decodeURIComponent(raw)
    } catch {
      out[key] = raw
    }
  }
  return out
}
