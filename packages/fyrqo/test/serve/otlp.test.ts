/**
 * The OTLP exporter and a collector that is slow, away or refuses: how often it is asked, what is held and dropped, and
 * how long a stop waits. `crates/fyrqo-server/tests/telemetry.rs` checks the same of the Rust server.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Exporter, type ServerSpan } from '../../src/serve/otlp.ts'

const BATCH = 512
const QUEUE = 2048

const span = (): ServerSpan => ({
  trace: {
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    spanId: '00f067aa0ba902b7',
    parentId: undefined,
    sampled: true,
    traceparent: '',
  },
  name: 'GET /',
  start: '1',
  end: '2',
  attributes: {},
  error: false,
})

type Answer = (signal: AbortSignal, spans: number) => Response | Promise<Response>

/** An exporter to a collector that answers `answer()`: the paths it was asked for, and the spans in each. */
function exporting(answer: Answer, metrics: boolean | (() => never) = false) {
  const calls: { path: string; spans: number }[] = []
  const send = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const spans = String(init?.body).split('"spanId"').length - 1
    calls.push({ path: new URL(String(input)).pathname, spans })
    return answer(init?.signal ?? new AbortController().signal, spans)
  }
  const exporter = new Exporter({
    endpoint: 'http://collector:4318',
    resource: { 'service.name': 'shop' },
    headers: {},
    fetch: Object.assign(send, { preconnect: fetch.preconnect }),
    interval: 60_000,
    batch: BATCH,
    queue: QUEUE,
    metrics:
      metrics === true
        ? () => ({
            snapshot: { buckets: [], cumulative: [], sum: 0, total: 0, requests: [], isr: [] },
            inflight: 0,
            start: '1',
          })
        : metrics || undefined,
  })
  /** `n` finished requests, each in a turn of its own, as a server has them. */
  const record = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      exporter.record(span())
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  return { exporter, calls, record }
}

/** The exporter's clock, which the test moves; without jitter a pause is half its ceiling. */
let now = 0
let restore: () => void
const said: string[] = []
beforeEach(() => {
  now = 1000
  said.length = 0
  const spies = [
    spyOn(performance, 'now').mockImplementation(() => now),
    spyOn(Math, 'random').mockImplementation(() => 0),
    ...(['error', 'warn'] as const).map((how) =>
      spyOn(console, how).mockImplementation((...line: unknown[]) => {
        said.push(line.map(String).join(' '))
      }),
    ),
  ]
  restore = () => {
    for (const s of spies) s.mockRestore()
  }
})
afterEach(() => restore())

const refused = (): never => {
  throw new TypeError('connection refused')
}
const silent: Answer = (signal) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
const status =
  (code: number, headers: Record<string, string> = {}): Answer =>
  () =>
    new Response('', { status: code, headers })

test('counts that cannot be read are said once, and the spans still go out', async () => {
  const { exporter, calls, record } = exporting(status(200), () => {
    throw new Error('the folder is gone')
  })
  await record(1)
  await exporter.flush()
  await exporter.flush()
  expect(calls).toEqual([{ path: '/v1/traces', spans: 1 }])
  expect(said).toEqual([
    expect.stringContaining('the metrics could not be read: Error: the folder'),
  ])
  await exporter.stop(0)
})

describe('a collector that is away', () => {
  test('is asked once, then after a pause that grows, whatever the traffic', async () => {
    const { exporter, calls, record } = exporting(refused)
    await record(10_000)
    expect(calls).toHaveLength(1)
    expect(exporter.dropped).toBe(10_000 - QUEUE)
    expect(said).toEqual([
      '[fyrqo] telemetry: sending to http://collector:4318/v1/traces failed, trying again in 1 s: TypeError: connection refused',
    ])
    // 0.5 s, 1 s, 2 s … up to 15 s (the ceilings are 1 s to 30 s, and the jitter is their upper half).
    for (const pause of [500, 1000, 2000, 4000, 8000, 15_000, 15_000]) {
      const before = calls.length
      now += pause - 1
      await record(2)
      expect(calls).toHaveLength(before)
      now += 1
      await record(2)
      expect(calls).toHaveLength(before + 1)
    }
    expect(said).toHaveLength(1)
    await exporter.stop(0)
  })

  test('holds the newest spans, and gets them once it is back', async () => {
    let up = false
    const { exporter, calls, record } = exporting(() => (up ? new Response('{}') : refused()))
    await record(3000)
    up = true
    now += 500
    await record(1)
    expect(calls.slice(1).reduce((n, c) => n + c.spans, 0)).toBe(QUEUE)
    expect(exporter.dropped).toBe(3001 - QUEUE)
    expect(said[1]).toBe(
      `[fyrqo] telemetry: sending to http://collector:4318/v1/traces works again (spans dropped so far: ${3001 - QUEUE})`,
    )
    await exporter.stop(0)
  })

  test('one that never answers has one request at a time', async () => {
    const { exporter, calls, record } = exporting(silent)
    await record(10_000)
    void exporter.flush()
    void exporter.flush()
    expect(calls).toHaveLength(1)
    await exporter.stop(20)
    expect(exporter.dropped).toBe(10_000)
    // Nor does it get another one once the stop is over.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toHaveLength(1)
  })
})

describe('a collector that answers with an error', () => {
  const later = (ms: number): string => new Date(Date.now() + ms).toUTCString()
  test.each([
    ['429, in seconds', 429, '7', 7000],
    ['503, as a date', 503, later(20_000), 18_000],
    // Not at once: the pause of its own.
    ['503, 0 seconds', 503, '0', 500],
  ])('Retry-After is respected: %s', async (_name, code, value, pause) => {
    const { exporter, calls, record } = exporting(status(code, { 'retry-after': value }))
    await record(3000)
    expect(calls).toHaveLength(1)
    now += pause - 1
    await record(1)
    expect(calls).toHaveLength(1)
    now += 2001
    await record(1)
    expect(calls).toHaveLength(2)
    await exporter.stop(0)
  })

  test('one it gives for good loses that batch only: the next ones and the metrics are sent', async () => {
    let first = true
    const { exporter, calls, record } = exporting(() => {
      const code = first ? 400 : 200
      first = false
      return new Response('{}', { status: code })
    }, true)
    await record(BATCH * 3)
    await exporter.flush()
    expect(calls.map((c) => c.path)).toEqual([
      '/v1/traces',
      '/v1/traces',
      '/v1/traces',
      '/v1/metrics',
    ])
    expect(exporter.dropped).toBe(BATCH)
    expect(said[0]).toBe(
      '[fyrqo] telemetry: sending to http://collector:4318/v1/traces was refused (400): what was sent is lost',
    )
    await exporter.stop(0)
  })
})

describe('a request too large for the collector', () => {
  test('goes in halves, and the next ones are that small too', async () => {
    const small: Answer = (_, spans) => new Response('{}', { status: spans > 150 ? 413 : 200 })
    const { exporter, calls, record } = exporting(small, true)
    await record(BATCH)
    await exporter.flush()
    const sent = calls.filter((c) => c.path === '/v1/traces').map((c) => c.spans)
    expect(sent).toEqual([512, 256, 128, 128, 128, 128])
    await record(128)
    await exporter.flush()
    expect(calls.filter((c) => c.path === '/v1/traces').at(-1)?.spans).toBe(128)
    expect(exporter.dropped).toBe(0)
    expect(said).toEqual([
      '[fyrqo] telemetry: 512 spans in one request are too large for the collector (413): sending at most 256',
      '[fyrqo] telemetry: 256 spans in one request are too large for the collector (413): sending at most 128',
    ])
    await exporter.stop(0)
  })

  test('a single span that it refuses is lost, and the next ones are sent', async () => {
    let first = true
    const { exporter, calls, record } = exporting(() => {
      const code = first ? 413 : 200
      first = false
      return new Response('{}', { status: code })
    })
    await record(1)
    await exporter.flush()
    await record(2)
    await exporter.flush()
    expect(calls.map((c) => c.spans)).toEqual([1, 2])
    expect(exporter.dropped).toBe(1)
    await exporter.stop(0)
  })

  test('what a visitor writes does not make it so: each text has a limit', async () => {
    const { exporter } = exporting(status(200))
    const long = { ...span(), attributes: { 'user_agent.original': 'x'.repeat(7000), n: 1 } }
    exporter.record(long)
    const body = JSON.stringify(exporter.tracesBody([long]))
    expect(body).toContain(`"${'x'.repeat(512)}"`)
    expect(body).toContain('{"key":"n","value":{"intValue":"1"}}')
    await exporter.stop(0)
  })
})

describe('a stop', () => {
  test('sends what is left and the metrics, even in a pause', async () => {
    let up = false
    const { exporter, calls, record } = exporting(
      () => (up ? new Response('{}') : new Response('', { status: 503 })),
      true,
    )
    await record(BATCH)
    up = true
    await exporter.stop(1000)
    expect(calls).toEqual([
      { path: '/v1/traces', spans: BATCH },
      { path: '/v1/traces', spans: BATCH },
      { path: '/v1/metrics', spans: 0 },
    ])
    expect(exporter.dropped).toBe(0)
  })

  test('waits its time for a collector that never answers, then drops what is left and says so', async () => {
    let ended = false
    const { exporter, record } = exporting((signal, spans) => {
      signal.addEventListener('abort', () => {
        ended = true
      })
      return silent(signal, spans)
    })
    await record(BATCH + 10)
    const started = Date.now()
    await exporter.stop(50)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(ended).toBe(true)
    expect(exporter.dropped).toBe(BATCH + 10)
    await new Promise((resolve) => setImmediate(resolve))
    expect(said).toEqual([
      `[fyrqo] telemetry: spans not sent before the stop: ${BATCH + 10}`,
      '[fyrqo] telemetry: sending to http://collector:4318/v1/traces failed: no answer before the server stopped',
    ])
  })
})
