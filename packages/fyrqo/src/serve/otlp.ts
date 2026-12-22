/**
 * The OTLP/HTTP exporter for `server.telemetry` (RFC 0018): spans and metrics as OTLP JSON
 * (https://opentelemetry.io/docs/specs/otlp/), posted to a collector with `fetch`. No dependency: an app that
 * wants the OpenTelemetry SDK's own exporters runs a collector next to it. `fyrqo-server` sends the same JSON.
 */

import type { TraceContext } from '#config'
import { OTLP_SEND_TIMEOUT } from '#config/defaults'
import type { MetricsSnapshot } from './metrics.ts'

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
  serviceName: string
  headers: Record<string, string>
  fetch: typeof fetch
  /** `telemetry.batch`: spans per request to the collector. */
  batch: number
  /** `telemetry.queue`: spans held while the collector is slow or away; past it the oldest go. */
  queue: number
  /** Where `fyrqo.requests.in_flight` is read when metrics are sent. */
  metrics: (() => { snapshot: MetricsSnapshot; inflight: number; start: string }) | undefined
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

/** Buffers spans and sends them, and the metrics, on `flush()`. */
export class Exporter {
  private queue: ServerSpan[] = []
  /** Spans dropped because the collector could not keep up (the queue is bounded). */
  dropped = 0
  /** Whether the last send failed: a failure is reported once, not on every flush. */
  private failing = false
  private sending: Promise<void> = Promise.resolve()

  constructor(private readonly o: ExporterOptions) {}

  private resource() {
    return {
      attributes: attributes({
        'service.name': this.o.serviceName,
        'telemetry.sdk.name': 'fyrqo',
        'telemetry.sdk.language': 'webjs',
      }),
    }
  }

  /** Adds a finished span; the oldest go when the queue is full. */
  record(span: ServerSpan): void {
    if (!span.trace.sampled) return
    this.queue.push(span)
    if (this.queue.length > this.o.queue) {
      this.queue.shift()
      this.dropped++
    }
    if (this.queue.length >= this.o.batch) void this.flush()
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
  metricsBody(m: { snapshot: MetricsSnapshot; inflight: number; start: string }): unknown {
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
              ],
            },
          ],
        },
      ],
    }
  }

  private async post(path: string, body: unknown): Promise<void> {
    try {
      const res = await this.o.fetch(`${this.o.endpoint.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: { ...this.o.headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(OTLP_SEND_TIMEOUT),
      })
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
      // The body is drained so the connection can be reused.
      await res.arrayBuffer()
      this.failing = false
    } catch (e) {
      if (!this.failing)
        console.error(`[fyrqo] telemetry: sending to ${this.o.endpoint} failed:`, e)
      this.failing = true
    }
  }

  /** Sends what is queued and the metrics. One send at a time: a flush waits for the one before. */
  flush(): Promise<void> {
    this.sending = this.sending.then(async () => {
      let remaining = this.queue.length
      while (this.queue.length > 0 && remaining > 0) {
        const batch = this.queue.splice(0, Math.min(remaining, this.o.batch))
        remaining -= batch.length
        await this.post('/v1/traces', this.tracesBody(batch))
        if (this.failing) {
          const skip = Math.max(0, batch.length + this.queue.length - this.o.queue)
          this.dropped += skip
          this.queue = batch.slice(skip).concat(this.queue)
          return
        }
      }
      const m = this.o.metrics?.()
      if (m) await this.post('/v1/metrics', this.metricsBody(m))
    })
    return this.sending
  }
}
