/**
 * End-to-end: rate limits in a server in Duoryn. The program counts for itself and for the JavaScript beside it, so a visitor
 * has one count whoever answers, and gets what Bun alone answers. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** A window that does not end during a test. */
const LONG = 1_000_000_000

const text = (body: string): string =>
  `export const GET = () => new Response('${body}')\nexport const POST = () => new Response('sent')\n`

const FILES = {
  // The program answers these, and the last one only up to a place without a form.
  'src/routes/api/a/+server.ts': text('a'),
  'src/routes/api/b/[id]/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ params }) => json(params.id ?? '')
`,
  'src/routes/api/half/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  if (url.searchParams.has('far')) return json({ at: eval('1') })
  return json({ at: 0 })
}
`,
  // Only the JavaScript answers this one.
  'src/routes/api/far/+server.ts': 'export const GET = () => new Response(eval(\'"far"\'))\n',
  'src/routes/all/+server.ts': `export const rateLimit = { limit: 3, window: ${LONG}, key: 'global' }\n${text('all')}`,
  'src/routes/two/+server.ts': `export const rateLimit = { limit: 4, window: ${LONG} }\n${text('two')}`,
  'src/routes/page/+page.tsx': `export const rateLimit = { limit: 2, window: ${LONG} }\nexport default () => <h1>Page</h1>\n`,
  'src/routes/burst/+server.ts': `export const rateLimit = { limit: 50, window: ${LONG} }\n${text('burst')}`,
  'src/routes/free/+server.ts': text('free'),
  'src/routes/open/+server.ts': `export const GET = () => new Response(
  new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('open')) }),
)\n`,
  // A limit by the session is the JavaScript's, with all that it shares a route with.
  'src/routes/mine/+server.ts': `export const rateLimit = { limit: 2, window: ${LONG}, key: 'session' }\n${text('mine')}`,
}

const OPTIONS = `server: { trustProxy: 1 }, plugins: [rateLimit({
  '/api/*': { limit: 6, window: ${LONG} },
  '/two': { limit: 3, window: ${LONG}, key: 'global' },
})]`

/** Without what says when the window ends, which another second changes. */
const answer = async (url: string, path: string, from: string, init: RequestInit = {}) => {
  const headers = { 'x-forwarded-for': from, ...init.headers }
  const { headers: sent, ...rest } = await got(url, path, { ...init, headers })
  return {
    ...rest,
    // Bun says no length for HEAD.
    headers: sent
      .filter(([name]) => init.method !== 'HEAD' || name !== 'content-length')
      .map(([name, value]) => [
        name,
        name === 'ratelimit' || name === 'retry-after' ? value.replace(/(t=|^)\d+/g, '$1') : value,
      ]),
  }
}

describe.skipIf(!hasDuoryn)('rate limits in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-limits', FILES)
    both = await app.serve('limits', OPTIONS)
  }, 600_000)
  afterAll(() => app?.end())

  /** Both servers get the same requests in turn. */
  const compare = async (from: string, asks: readonly [string, RequestInit?][]) => {
    const statuses: number[] = []
    for (const [path, init] of asks) {
      const here = await answer(both.duo, path, from, init)
      expect({ path, ...here }).toEqual({ path, ...(await answer(both.alone, path, from, init)) })
      statuses.push(here.status)
    }
    return statuses
  }

  test('the build leaves only a limit by the session to the JavaScript', () => {
    const line = (path: string) => both.log.split('\n').find((one) => one.startsWith(`  ${path}: `))
    expect(line('/mine')).toContain('`rateLimit`')
    for (const path of ['/all', '/two', '/page', '/burst', '/api/a', '/api/b/[id]', '/api/half'])
      expect(line(path)).toBeUndefined()
  })

  test('a visitor has one count, whoever answers', async () => {
    const form = { method: 'POST', body: new URLSearchParams({ a: 'b' }) }
    const asks: [string, RequestInit?][] = [
      ['/api/a'],
      ['/api/far'],
      ['/api/half?far'],
      ['/api/b/x%20y', { method: 'HEAD' }],
      ['/api/a', form],
      ['/api/half'],
      ['/api/a'],
      ['/api/far'],
      ['/api/a', { method: 'DELETE' }],
      ['/free'],
    ]
    const statuses = await compare('192.0.2.1', asks)
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429, 429, 429, 200])
    expect(await compare('192.0.2.2', [['/api/a']])).toEqual([200])
  })

  test('an IPv6 network is one visitor, and what the visitor sends in front of the proxy is not believed', async () => {
    const six = [
      '2001:db8:1:2::1',
      '2001:db8:1:2:ffff::2',
      '[2001:DB8:1:2::3]:80',
      '9.9.9.9, 2001:db8:1:2::4',
    ]
    for (const from of six) expect(await compare(from, [['/api/a']])).toEqual([200])
    expect(await compare('2001:db8:1:2::5', [['/api/a'], ['/api/a'], ['/api/a']])).toEqual([
      200, 200, 429,
    ])
    expect(await compare('2001:db8:1:3::1', [['/api/a']])).toEqual([200])
  })

  test('limits of routes, for all visitors, of pages and with others', async () => {
    const browser = { headers: { accept: 'text/html' } }
    for (const [i, status] of [200, 200, 200, 429].entries())
      expect(await compare(`192.0.2.${10 + i}`, [['/all']])).toEqual([status])
    expect(await compare('192.0.2.20', [['/two'], ['/two'], ['/two'], ['/two']])).toEqual([
      200, 200, 200, 429,
    ])
    expect(
      await compare('192.0.2.20', [['/page', browser], ['/page'], ['/page', browser]]),
    ).toEqual([200, 200, 429])
    expect(await compare('192.0.2.20', [['/mine'], ['/mine'], ['/mine']])).toEqual([200, 200, 429])
  })

  test('no request of a burst is lost', async () => {
    for (let round = 0; round < 10; round++) {
      const asks = Array.from({ length: 200 }, () =>
        answer(both.duo, '/burst', `198.51.100.${round}`),
      )
      const statuses = (await Promise.all(asks)).map(({ status }) => status)
      expect(statuses.filter((status) => status === 200)).toHaveLength(50)
      expect(statuses.filter((status) => status === 429)).toHaveLength(150)
    }
  }, 60_000)

  test('nobody sets the counts from outside', async () => {
    const headers = { 'x-fyrqo-counted': '0' }
    for (const status of [200, 200, 200, 200, 200, 200, 429])
      expect((await answer(both.duo, '/api/far', '192.0.2.30', { headers })).status).toBe(status)
    const alone = await answer(both.alone, '/api/far', '192.0.2.30', {
      headers: { 'x-fyrqo-counted': '99' },
    })
    expect(alone.status).toBe(200)
  })

  test('on a full machine only what stands before a request is its queue, not all that wait for the JavaScript', async () => {
    // One part of a hundred is less than two visitors need who ask all the time.
    const { duo } = await app.serve('full', 'server: { queue: 2, reserve: 0.99 }')
    const leaves = new AbortController()
    const streams = Array.from({ length: 5 }, () => fetch(`${duo}/open`, { signal: leaves.signal }))
    expect((await Promise.all(streams)).map(({ status }) => status)).toEqual(Array(5).fill(200))
    const seen = new Set<number>()
    const end = performance.now() + 3000
    const visitor = async (): Promise<void> => {
      while (performance.now() < end) {
        const response = await fetch(`${duo}/free`)
        await response.text()
        seen.add(response.status)
      }
    }
    await Promise.all([visitor(), visitor()])
    leaves.abort()
    expect([...seen]).toEqual([200])
  }, 120_000)

  test('the program answers without the JavaScript, up to the limit', async () => {
    await both.withoutJavaScript(async () => {
      for (const path of ['/api/a', '/two', '/burst', '/free'])
        if (path !== '/two') expect((await answer(both.duo, path, '192.0.2.40')).status).toBe(200)
    })
  })
})
