import { describe, expect, test } from 'bun:test'
import type { SlowEntry } from '../../src/serve/observe.ts'
import { createServer } from '../../src/serve/server.ts'
import type { LogEntry } from '../../src/serve/types.ts'
import { createHandler } from '../../src/server/handler.ts'

/** A Fyrqo app with one page with a loader, at `/blog/[slug]`: the same as `crates/fyrqo-server/tests/observe.rs`. */
const app = () =>
  createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/blog/[slug]',
        pattern: '/blog/[slug]',
        layouts: [],
        page: { default: () => 'post' as never, loader: () => 'post' },
      },
    ],
  })

const html = { accept: 'text/html' }
const get = (path: string, headers: Record<string, string> = html) =>
  new Request(`http://x${path}`, { headers })
const names = (value: string | null): string[] =>
  (value ?? '').split(',').map((e) => e.split(';')[0]?.trim() ?? '')

describe('the route on metrics, spans and logs (RFC 0029)', () => {
  test("the matched route's pattern labels them, and the client never sees it", async () => {
    const sent: unknown[] = []
    const logs: LogEntry[] = []
    const s = createServer(
      app(),
      {
        metrics: true,
        logs: { write: (e) => logs.push(e) },
        telemetry: { endpoint: 'http://collector:4318', sample: 1 },
      },
      {
        fetch: (async (_url: RequestInfo | URL, init?: RequestInit) => {
          sent.push(JSON.parse(String(init?.body)))
          return new Response('{}')
        }) as typeof fetch,
      },
    )
    const page = await s.fetch(get('/blog/hello?token=t'))
    expect(page.status).toBe(200)
    expect(page.headers.get('x-fyrqo-route')).toBeNull()
    expect(page.headers.get('x-fyrqo-timing')).toBeNull()
    expect((await s.fetch(get('/nope'))).status).toBe(404)
    const text = await (await s.fetch(get('/_fyrqo/metrics', {}))).text()
    expect(text).toContain(
      'fyrqo_requests_total{method="GET",route="/blog/[slug]",status="200"} 1\n',
    )
    expect(text).toContain('fyrqo_requests_total{method="GET",route="",status="404"} 1\n')
    expect(logs[0]?.route).toBe('/blog/[slug]')
    expect(logs[0]?.path).toBe('/blog/hello?token=[redacted]')
    expect(logs[1] && 'route' in logs[1]).toBe(false)
    s.drain()
    await s.idle()
    await s.stop(1000)
    const all = JSON.stringify(sent)
    expect(all).toContain('"name":"GET /blog/[slug]"')
    expect(all).toContain('{"key":"http.route","value":{"stringValue":"/blog/[slug]"}}')
    // The span of a request no route matched is named by its method alone.
    expect(all).toContain('"name":"GET","kind":2')
  })
})

describe('Server-Timing and slow requests (RFC 0029)', () => {
  test('only to a request with the profile token; none without a token outside dev', async () => {
    const s = createServer(app(), { profile: true, env: { FYRQO_PROFILE_TOKEN: 't0' } })
    const without = await s.fetch(get('/blog/hello'))
    expect(without.headers.get('server-timing')).toBeNull()
    expect(without.headers.get('x-fyrqo-timing')).toBeNull()
    const wrong = await s.fetch(get('/blog/hello', { ...html, authorization: 'Bearer nope' }))
    expect(wrong.headers.get('server-timing')).toBeNull()
    const right = await s.fetch(get('/blog/hello', { ...html, authorization: 'Bearer t0' }))
    expect(names(right.headers.get('server-timing'))).toEqual(['load', 'render', 'total'])
    expect(right.headers.get('server-timing')).toContain('load;desc="/blog/[slug]";dur=')
    expect(right.headers.get('x-fyrqo-timing')).toBeNull()
    const open = createServer(app(), { profile: true })
    expect((await open.fetch(get('/blog/hello'))).headers.get('server-timing')).toBeNull()
  })

  test('profile.slow logs each slower request with its phases, without sending Server-Timing', async () => {
    const slow: SlowEntry[] = []
    const s = createServer(
      app(),
      { profile: { slow: 0 }, requestId: true },
      { slow: (e) => slow.push(e) },
    )
    const r = await s.fetch(get('/blog/hello?code=secret'))
    expect(r.headers.get('server-timing')).toBeNull()
    await s.fetch(get('/nope'))
    expect(slow).toHaveLength(2)
    const [page, missing] = slow
    expect(page).toMatchObject({
      method: 'GET',
      path: '/blog/hello?code=[redacted]',
      route: '/blog/[slug]',
      status: 200,
      runtime: 'js',
    })
    expect(page?.id).toBe(r.headers.get('x-request-id') ?? '')
    expect(Object.keys(page?.phases ?? {})).toEqual(['load', 'render'])
    expect(page?.ms).toBeGreaterThan(0)
    expect(missing && 'route' in missing).toBe(false)
    // Off unless set.
    const none: SlowEntry[] = []
    await createServer(app(), { profile: true }, { slow: (e) => none.push(e) }).fetch(
      get('/blog/a'),
    )
    expect(none).toEqual([])
  })
})
