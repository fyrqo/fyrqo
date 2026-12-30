/** `telemetry()` for the program in front of the JavaScript: what started it sends its spans and what it has counted. */
import { readEnv } from '#config'
import { METRICS_BUCKETS, OTLP_STOP_TIMEOUT, TELEMETRY_SAMPLE } from '#config/defaults'
import { DUORYN_SAMPLE_PARTS } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import { IN_FLIGHT, SPANS_DROPPED } from '../counts.ts'
import { feature, stageOf } from '../features.ts'
import { writeBytes } from '../log.ts'
import { snapshotOf } from '../metrics.ts'
import { type Exporter, nowNanos, type ServerSpan } from '../otlp.ts'
import { exporterOf, type Telemetry } from '../telemetry.ts'
import type { ServeOptions } from '../types.ts'
import { countHere, frontCounts } from './duoryn-counts.ts'

const LINE_END = 10

/** Two processes at once can write into each other's line when it is a very long one: such a line has no span. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** A span in a line of the program (`traces.duo`). */
export function readSpan(text: string): ServerSpan | undefined {
  const told = parsed(text)
  if (!isRecord(told) || !isRecord(told.attributes)) return undefined
  const { traceId, spanId, parentId, name, start, end } = told
  const texts = [traceId, spanId, name, start, end].filter((one) => typeof one === 'string')
  const [trace, span, called, from, to] = texts
  if (!trace || !span || !called || !from || !to) return undefined
  const attributes: ServerSpan['attributes'] = {}
  for (const [key, value] of Object.entries(told.attributes))
    if (typeof value === 'string' || typeof value === 'number') attributes[key] = value
  return {
    trace: {
      traceId: trace,
      spanId: span,
      parentId: typeof parentId === 'string' ? parentId : undefined,
      sampled: true,
      traceparent: `00-${trace}-${span}-01`,
    },
    name: called,
    start: from,
    end: to,
    attributes,
    error: Number(attributes['http.response.status_code']) >= 500,
  }
}

/** Takes the spans out of what a program writes. All else goes to `on`, whole lines at a time. */
export class SpanLines {
  private readonly mark: Buffer
  private rest = Buffer.alloc(0)

  constructor(
    mark: string,
    private readonly take: (span: ServerSpan) => void,
    private readonly on: (bytes: Buffer) => void,
  ) {
    this.mark = Buffer.from(mark)
  }

  write(bytes: Buffer): void {
    const all = this.rest.length ? Buffer.concat([this.rest, bytes]) : bytes
    let from = 0
    // What is not a span and not passed on yet.
    let kept = 0
    for (let end = all.indexOf(LINE_END); end >= 0; end = all.indexOf(LINE_END, from)) {
      if (all.subarray(from, from + this.mark.length).equals(this.mark)) {
        if (from > kept) this.on(all.subarray(kept, from))
        const span = readSpan(all.toString('utf8', from + this.mark.length, end))
        if (span) this.take(span)
        kept = end + 1
      }
      from = end + 1
    }
    if (from > kept) this.on(all.subarray(kept, from))
    this.rest = Buffer.from(all.subarray(from))
  }

  /** The program has ended: a line without an end is passed on. */
  end(): void {
    if (this.rest.length) this.on(this.rest)
    this.rest = Buffer.alloc(0)
  }
}

/** What sends the program's part, or nothing where this stage has no telemetry. */
export function frontTelemetry(options: ServeOptions, folder: string) {
  const on = feature<Telemetry>(options.telemetry, stageOf())
  if (!on) return undefined
  const { env = {} } = options
  const start = nowNanos()
  const buckets = feature<{ buckets?: readonly number[] }>(options.metrics, stageOf())?.buckets
  const setting = (name: string): string | undefined => {
    const value = env[name] ?? readEnv(name)
    return typeof value === 'string' && value !== '' ? value : undefined
  }
  const metrics = () => {
    // A scrape is answered by another process, which can't ask this one.
    countHere(folder, { [SPANS_DROPPED]: exporter.dropped })
    const counts = frontCounts(folder)
    const snapshot = snapshotOf(counts, buckets ?? METRICS_BUCKETS)
    return { snapshot, inflight: counts[IN_FLIGHT] ?? 0, start }
  }
  const exporter: Exporter = exporterOf(on, setting, { fetch, metrics })
  // Nobody but this process and the program knows it, so no text of a visitor in the log can be a span.
  const mark = `${crypto.randomUUID()} `
  const sample = Math.round((on.sample ?? TELEMETRY_SAMPLE) * DUORYN_SAMPLE_PARTS)
  return {
    /** What the program is told. */
    told: `${mark}\n${sample}`,
    lines: () =>
      new SpanLines(
        mark,
        (span) => exporter.record(span),
        (bytes) => writeBytes(bytes, 'stdout'),
      ),
    stop: (ms: number) => exporter.stop(Math.min(ms, on.stopTimeout ?? OTLP_STOP_TIMEOUT)),
  }
}
