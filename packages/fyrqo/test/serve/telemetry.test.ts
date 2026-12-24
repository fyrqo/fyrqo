import { describe, expect, test } from 'bun:test'
import { parseTraceparent, traceFor } from '../../src/config/trace.ts'
import { workerLine } from '../../src/serve/relay.ts'
import { createServer } from '../../src/serve/server.ts'
import type { LogEntry } from '../../src/serve/types.ts'
import { createHandler } from '../../src/server/handler.ts'

const PARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'

/** A collector that keeps what it was sent. */
function collector() {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    })
    return new Response('{}')
  }
  return { sent, fetch: fetch as typeof globalThis.fetch }
}

describe('trace context', () => {
  test('traceparent is continued when valid and started otherwise', () => {
    const t = traceFor(PARENT, 0)
    expect(t.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736')
    expect(t.parentId).toBe('00f067aa0ba902b7')
    expect(t.sampled).toBe(true)
    expect(t.spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(t.traceparent).toBe(`00-4bf92f3577b34da6a3ce929d0e0e4736-${t.spanId}-01`)
    for (const bad of [
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01',
      '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01',
      'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      `${PARENT}-extra`,
      '00-short-00f067aa0ba902b7-01',
    ])
      expect(parseTraceparent(bad)).toBeNull()
    expect(
      parseTraceparent('01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00-later'),
    ).not.toBeNull()
    const fresh = traceFor(null, 0)
    expect(fresh.traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(fresh.sampled).toBe(false)
    expect(traceFor(null, 1).sampled).toBe(true)
  })
})

describe('telemetry', () => {
  test('a span per request, continued from traceparent, with the metrics; logs and the app see the trace', async () => {
    const c = collector()
    const logs: LogEntry[] = []
    let seen: unknown
    const s = createServer(
      async (r, p) => {
        seen = p.trace?.traceparent
        return new Response('x', { status: new URL(r.url).pathname === '/boom' ? 500 : 200 })
      },
      {
        telemetry: {
          endpoint: 'http://collector:4318/',
          serviceName: 'shop',
          headers: { 'x-key': 'k' },
        },
        logs: { write: (e) => logs.push(e) },
      },
      { fetch: c.fetch },
    )
    await s.fetch(new Request('http://shop.test/cart?id=1', { headers: { traceparent: PARENT } }))
    await s.fetch(new Request('http://shop.test/boom'))
    expect(String(seen)).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(logs[0]?.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736')
    expect(logs[0]?.spanId).toMatch(/^[0-9a-f]{16}$/)
    s.drain()
    await s.idle()
    await s.stop(1000)
    const traces = c.sent.find((x) => x.url === 'http://collector:4318/v1/traces')
    const metrics = c.sent.find((x) => x.url === 'http://collector:4318/v1/metrics')
    expect(traces?.headers.get('x-key')).toBe('k')
    expect(traces?.headers.get('content-type')).toBe('application/json')
    const text = JSON.stringify(traces?.body)
    expect(text).toContain('"service.name","value":{"stringValue":"shop"}')
    expect(text).toContain('"traceId":"4bf92f3577b34da6a3ce929d0e0e4736"')
    expect(text).toContain('"parentSpanId":"00f067aa0ba902b7"')
    expect(text).toContain('"key":"url.path","value":{"stringValue":"/cart"}')
    expect(text).toContain('"key":"http.response.status_code","value":{"intValue":"500"}')
    expect(text).toContain('"status":{"code":2}')
    const m = JSON.stringify(metrics?.body)
    expect(m).toContain('"name":"fyrqo.requests"')
    expect(m).toContain('"name":"fyrqo.request.duration"')
    expect(m).toContain('"count":"2"')
    expect(m).toContain('"bucketCounts":["')
  })

  test('the OpenTelemetry variables win over the config; an unsampled trace is logged, not sent', async () => {
    const c = collector()
    const s = createServer(
      async () => new Response('x'),
      {
        telemetry: { endpoint: 'http://config:4318', sample: 0 },
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: 'http://env:4318',
          OTEL_SERVICE_NAME: 'from-env',
          OTEL_EXPORTER_OTLP_HEADERS: 'api-key=a%20b',
        },
      },
      { fetch: c.fetch },
    )
    await s.fetch(new Request('http://x/'))
    s.drain()
    await s.idle()
    await s.stop(1000)
    expect(c.sent.map((x) => x.url)).toEqual(['http://env:4318/v1/metrics'])
    expect(c.sent[0]?.headers.get('api-key')).toBe('a b')
    expect(JSON.stringify(c.sent[0]?.body)).toContain('"stringValue":"from-env"')
  })

  test('every process has a name of its own, and the given attributes', async () => {
    /** What names the process in everything that a server with these variables sends (`name=value` each). */
    const named = async (env: Record<string, string>, id?: number): Promise<string[]> => {
      const c = collector()
      const s = createServer(
        async () => new Response('x'),
        { telemetry: { endpoint: 'http://collector:4318', serviceName: 'shop' }, env },
        { fetch: c.fetch, worker: id === undefined ? undefined : { ...workerLine(() => {}), id } },
      )
      await s.fetch(new Request('http://x/'))
      s.drain()
      await s.idle()
      await s.stop(1000)
      const all = c.sent.map((x) => {
        const resource = JSON.stringify(x.body).split('"scope')[0] ?? ''
        const pairs = resource.matchAll(/"key":"([^"]+)","value":\{"stringValue":"([^"]+)"\}/g)
        return Array.from(pairs, ([, key, value]) => `${key}=${value}`)
      })
      expect(all).toHaveLength(2)
      expect(all[0]).toEqual(all[1] ?? [])
      return all[0] ?? []
    }
    const own = [await named({}), await named({})]
    for (const of of own)
      expect(of).toEqual([
        'service.name=shop',
        expect.stringMatching(/^service\.instance\.id=[\da-f-]{36}$/),
        'telemetry.sdk.name=fyrqo',
        'telemetry.sdk.language=webjs',
      ])
    expect(own[0]?.[1]).not.toBe(own[1]?.[1])
    const OTEL_RESOURCE_ATTRIBUTES =
      'deployment.environment.name=prod, service.instance.id=web-1,service.name=till,team=a%2Cb'
    expect((await named({ OTEL_RESOURCE_ATTRIBUTES })).slice(0, 4)).toEqual([
      'service.name=till',
      'service.instance.id=web-1',
      'deployment.environment.name=prod',
      'team=a,b',
    ])
    const third = await named({ OTEL_RESOURCE_ATTRIBUTES, OTEL_SERVICE_NAME: 'from-env' }, 3)
    expect(third.slice(0, 2)).toEqual(['service.name=from-env', 'service.instance.id=web-1-3'])
  })

  test('audit events carry the trace id', async () => {
    const events: unknown[] = []
    const handler = createHandler({
      routes: [],
      manifest: { islands: {}, loader: '' },
      hooks: {
        handle: ({ ctx, resolve }) => {
          ctx.audit('looked', {})
          return resolve(ctx)
        },
        audit: (e) => {
          events.push(e)
        },
      },
    })
    const s = createServer(handler, { telemetry: true }, { fetch: collector().fetch })
    await s.fetch(new Request('http://x/', { headers: { traceparent: PARENT } }))
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      event: 'looked',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    })
  })
})

describe('telemetry bounds', () => {
  /** The spans in each send to `/v1/traces`, in order. */
  const spansPerSend = (sent: ReturnType<typeof collector>['sent']): number[] =>
    sent
      .filter((x) => x.url.endsWith('/v1/traces'))
      .map((x) => JSON.stringify(x.body).split('"spanId"').length - 1)

  test('batch: the spans per send', async () => {
    const c = collector()
    const s = createServer(
      async () => new Response('x'),
      { telemetry: { endpoint: 'http://collector:4318', batch: 1 } },
      { fetch: c.fetch },
    )
    for (let i = 0; i < 2; i++)
      await s.fetch(new Request('http://x/', { headers: { traceparent: PARENT } }))
    s.drain()
    await s.idle()
    await s.stop(1000)
    expect(spansPerSend(c.sent)).toEqual([1, 1])
  })

  test('queue: the spans held while nothing is sent; past it the oldest go', async () => {
    const c = collector()
    const s = createServer(
      async () => new Response('x'),
      { telemetry: { endpoint: 'http://collector:4318', batch: 10, queue: 1 } },
      { fetch: c.fetch },
    )
    for (let i = 0; i < 3; i++)
      await s.fetch(new Request('http://x/', { headers: { traceparent: PARENT } }))
    s.drain()
    await s.idle()
    await s.stop(1000)
    expect(spansPerSend(c.sent)).toEqual([1])
  })
})

describe('a collector that never answers', () => {
  const silent = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    new Promise((_, reject) =>
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
    )) as typeof fetch

  test('takes no time from onStop, and the stop waits stopTimeout for it', async () => {
    const done: string[] = []
    const app = Object.assign(async () => new Response('x'), {
      async stop() {
        await Bun.sleep(100)
        done.push('onStop')
      },
    })
    const telemetry = { endpoint: 'http://collector:4318', batch: 1, stopTimeout: 50 }
    const s = createServer(app, { telemetry, metrics: true }, { fetch: silent })
    await s.fetch(new Request('http://x/', { headers: { traceparent: PARENT } }))
    s.drain()
    // Requests and their background work are what `idle` waits for, not telemetry.
    await s.idle()
    const started = performance.now()
    await s.stop(5000)
    expect(done).toEqual(['onStop'])
    expect(performance.now() - started).toBeLessThan(4000)
    const text = await (await s.fetch(new Request('http://x/_fyrqo/metrics'))).text()
    expect(text).toContain(
      '# TYPE fyrqo_telemetry_spans_dropped_total counter\nfyrqo_telemetry_spans_dropped_total 1\n',
    )
  })
})
