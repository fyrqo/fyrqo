/**
 * End-to-end: `telemetry()` and `profile.slow` in a server in Duoryn. A collector gets the same spans and counts as from the
 * app on Bun alone, whoever answers. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the
 * system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn, hasRust } from './fixtures/duoryn-both.ts'
import { ASKED, LOG_FILES, LOG_HOOKS } from './fixtures/duoryn-logs.ts'

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736'
const from = (traceparent: string): RequestInit => ({ headers: { traceparent } })

const TRACED: readonly (readonly [string, RequestInit?])[] = [
  ...ASKED,
  ['/api/hello', from(`00-${TRACE}-00f067aa0ba902b7-01`)],
  ['/api/hello', from(`00-${TRACE}-00f067aa0ba902b7-00`)],
  ['/api/hello', from(`01-${TRACE}-00f067aa0ba902b7-03-more`)],
  ['/api/hello', from(`00-${TRACE}-00f067aa0ba902b7-01-more`)],
  ['/api/hello', from(`00-${'0'.repeat(32)}-00f067aa0ba902b7-01`)],
  ['/api/hello', from('no trace')],
  ['/mine', from(`00-${TRACE}-00f067aa0ba902b7-01`)],
  [`/api/hello?${'q'.repeat(3000)}`, { headers: { 'user-agent': 'x"'.repeat(1500) } }],
  [`/${'long'.repeat(700)}`],
  ['/about', { headers: { 'user-agent': `é "${'x'.repeat(600)}"` } }],
  // A proxy that takes HTTPS: the span has the visitor, and the address of the proxy's own request.
  [
    '/api/hello',
    {
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'shop.example',
        'x-forwarded-for': '192.0.2.7',
      },
    },
  ],
]

interface Attribute {
  key: string
  value: { stringValue?: string; intValue?: string }
}
interface Span {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: number
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes: Attribute[]
  status: object
}
interface Metric {
  name: string
  sum?: { dataPoints: { asInt: string }[] }
}
interface Sent {
  resourceSpans?: { scopeSpans: { spans: Span[] }[] }[]
  resourceMetrics?: {
    resource: { attributes: Attribute[] }
    scopeMetrics: { metrics: Metric[] }[]
  }[]
}

const textOf = (all: Attribute[], key: string): string =>
  all.find((one) => one.key === key)?.value.stringValue ?? ''

/** Keeps what the servers send, by the name of the service. */
function collector() {
  const sent = new Map<string, Sent[]>()
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const name = new URL(request.url).pathname.split('/')[1] ?? ''
      const body: Sent = JSON.parse(await request.text())
      sent.set(name, [...(sent.get(name) ?? []), body])
      return Response.json({})
    },
  })
  const spans = (name: string): Span[] =>
    (sent.get(name) ?? []).flatMap((one) =>
      (one.resourceSpans ?? []).flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)),
    )
  /** The requests that all processes have counted: each says its own sum, the last one holds. */
  const counted = (name: string): number => {
    const latest = new Map<string, number>()
    for (const { resourceMetrics = [] } of sent.get(name) ?? [])
      for (const { resource, scopeMetrics } of resourceMetrics) {
        const metric = scopeMetrics
          .flatMap((one) => one.metrics)
          .find((one) => one.name === 'fyrqo.requests')
        const points = metric?.sum?.dataPoints ?? []
        latest.set(
          textOf(resource.attributes, 'service.instance.id'),
          points.reduce((sum, one) => sum + Number(one.asInt), 0),
        )
      }
    return [...latest.values()].reduce((sum, n) => sum + n, 0)
  }
  return { url: server.url.origin, spans, counted, stop: () => server.stop(true) }
}

/** A span without what differs from one request to the next. */
const plain = ({ name, kind, parentSpanId, traceId, attributes, status }: Span) => ({
  name,
  kind,
  parentSpanId,
  traceId: traceId === TRACE ? TRACE : 'one of its own',
  attributes: attributes.map(({ key, value }) => [key, value.stringValue ?? value.intValue]),
  status,
})

for (const beside of ['ts', 'rust'] as const)
  describe.skipIf(!hasDuoryn || (beside === 'rust' && !hasRust))(
    `the traces of a server in Duoryn: ${beside} beside`,
    () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      const to = collector()
      const names = ['alone', 'duo'] as const
      beforeAll(async () => {
        app = bothServers(
          `duoryn-traces-${beside}`,
          { ...LOG_FILES, ...(beside === 'ts' && LOG_HOOKS) },
          beside,
        )
        let builds = 0
        const config = () =>
          `server: { trustProxy: 1, forwardedHost: true }, plugins: [logs(), profile({ slow: 0.0001 }), telemetry({ endpoint: '${to.url}/${names[builds++]}', interval: 200 })]`
        both = await app.serve('traces', config)
        for (const [path, init] of TRACED)
          for (const name of names) await got(both[name], path, init)
        const all = () => names.every((name) => to.counted(name) >= TRACED.length)
        for (let i = 0; i < 100 && !all(); i++) await Bun.sleep(100)
      }, 600_000)
      afterAll(async () => {
        await app?.end()
        to.stop()
      })

      test('only one route is the JavaScript\u2019s', () => {
        expect(both.log).toMatch(/(JavaScript|Rust server) answers.*\/mine/s)
        expect(both.log).toContain('Duoryn answers')
      })
      test('the collector gets the same spans', () => {
        const of = (name: string) =>
          to
            .spans(name)
            .map((span) => JSON.stringify(plain(span)))
            .sort()
        expect(of('duo')).toEqual(of('alone'))
        // One caller does not record its trace.
        expect(of('duo')).toHaveLength(TRACED.length - 1)
      })
      test('a span has IDs of its own and the time that it took', () => {
        const spans = to.spans('duo')
        expect(new Set(spans.map((one) => one.spanId)).size).toBe(spans.length)
        for (const { spanId, traceId, startTimeUnixNano, endTimeUnixNano } of spans) {
          expect([spanId, traceId].join(' ')).toMatch(/^[\da-f]{16} [\da-f]{32}$/)
          const took = Number(BigInt(endTimeUnixNano) - BigInt(startTimeUnixNano)) / 1e6
          expect(took).toBeGreaterThan(0)
          expect(took).toBeLessThan(5000)
          expect(
            Math.abs(Number(BigInt(startTimeUnixNano) / 1_000_000n) - Date.now()),
          ).toBeLessThan(6e5)
        }
      })
      test('all requests are counted once', () => {
        for (const name of names) expect(to.counted(name), name).toBe(TRACED.length)
      })
      test('a line of the log names its span, and none is in the log', () => {
        const ids = new Set(to.spans('duo').map((one) => `${one.traceId} ${one.spanId}`))
        const { out } = both.written().duo
        const lines = out.trim().split('\n').slice(1)
        expect(lines).toHaveLength(TRACED.length)
        const found = lines
          .map((line) => JSON.parse(line))
          .map((one) => `${one.traceId} ${one.spanId}`)
        expect(found.filter((one) => ids.has(one))).toHaveLength(TRACED.length - 1)
      })
      test('a slow request has its line', () => {
        const slow = (text: string) =>
          text
            .split('\n')
            .filter((line) => line.startsWith('{"slow"'))
            .map((line) => {
              const { time, id, ms, phases, runtime, ...rest } = JSON.parse(line).slow
              expect([typeof time, typeof ms, typeof phases]).toEqual([
                'string',
                'number',
                'object',
              ])
              return rest
            })
        const { alone, duo } = both.written()
        expect(slow(duo.err)).toEqual(slow(alone.err))
        expect(slow(duo.err)).toHaveLength(TRACED.length)
      })
    },
  )

test.skipIf(!hasDuoryn)(
  'a stage without them has neither traces nor slow lines',
  async () => {
    const app = bothServers('duoryn-untraced', LOG_FILES)
    try {
      const off = '{ dev: true, production: false }'
      const both = await app.serve('off', `plugins: [profile(${off}), telemetry(${off})]`)
      for (const name of ['alone', 'duo'] as const) {
        expect(
          (await got(both[name], '/api/hello', from(`00-${TRACE}-00f067aa0ba902b7-01`))).status,
        ).toBe(200)
        expect(both.written()[name].err).toBe('')
      }
      expect(both.written().duo.out.trim().split('\n')).toHaveLength(1)
    } finally {
      await app.end()
    }
  },
  600_000,
)
