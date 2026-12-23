/**
 * Whatever ends a request, its answer has the headers and the cookies the app set for it, and nothing of an answer
 * whose place it took. The Rust runtime's are in `crates/fyrqo/tests/hooks.rs`; `e2e/rust-answers.test.ts` asks both
 * servers.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Await, Suspense } from '#core'
import type { LayoutModule, PageModule, RequestContext, RouteDef } from '#router'
import { etagCode } from '../../src/server/etag.ts'
import { createAppHandler, createHandler, type Hooks } from '../../src/server/handler.ts'
import { defer, error, json, redirect, sleep } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

const html = (text: string) => new SSRNode(text) as never
const manifest = { islands: {}, loader: '' }
const HTML = { headers: { accept: 'text/html' } }

let logged: ReturnType<typeof spyOn<Console, 'error'>>
beforeEach(() => {
  logged = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => logged.mockRestore())

/** What the route sets for its answer. */
const sets = (ctx: RequestContext): void => {
  ctx.setHeader('x-route', '1')
  ctx.cookies.set('seen', '1')
}
const page: PageModule = {
  loader: (ctx) => {
    sets(ctx)
    if (ctx.url.searchParams.has('broken')) throw new Error('broken')
    return { ok: true }
  },
  default: () => html('<h1>Page</h1>'),
}
const streamed: PageModule = {
  loader: (ctx) => {
    sets(ctx)
    return { late: defer(sleep(1, 'late')) }
  },
  default: ({ data }: { data: { late: Promise<string> } }) =>
    Suspense({
      fallback: html('wait'),
      get children() {
        return Await({ value: data.late, children: (v) => html(String(v)) })
      },
    }) as never,
}
const endpoint: RouteDef['endpoint'] = {
  rules: { cache: 'public, max-age=5' },
  GET: (ctx) => {
    sets(ctx)
    return json({ ok: true })
  },
}
const layout: LayoutModule = {
  loader: (ctx) => {
    if (ctx.url.searchParams.has('kept')) ctx.setHeader('cache-control', 'public, max-age=60')
  },
  default: (p: { children?: unknown }) => p.children as never,
}
const boundary = { page: { default: () => html('<h1>Error</h1>') }, layouts: [layout] }
const routes: RouteDef[] = [
  { id: '/page', pattern: '/page', layouts: [layout], page, error: boundary },
  { id: '/streamed', pattern: '/streamed', layouts: [layout], page: streamed },
  { id: '/endpoint', pattern: '/endpoint', layouts: [layout], endpoint },
]

/** `handle` ends the request after the route answered, as `?late=` says. */
const handle: Hooks['handle'] = async ({ ctx, resolve }) => {
  const answer = await resolve(ctx)
  const late = ctx.url.searchParams.get('late')
  if (late === 'redirect') throw redirect('/elsewhere')
  if (late === 'error') throw error(403, 'Too late')
  return answer
}
const site = createHandler({ manifest, routes, hooks: { handle } })
const ask = (path: string, init: RequestInit = {}) => site(new Request(`http://x${path}`, init), {})

describe('an answer in place of the route’s', () => {
  test('has what the route set through `ctx`, and nothing of the page it took the place of', async () => {
    for (const path of ['/page', '/streamed', '/endpoint']) {
      const moved = await ask(`${path}?late=redirect`, HTML)
      expect([moved.status, [...moved.headers]], path).toEqual([
        303,
        [
          ['location', '/elsewhere'],
          ['x-route', '1'],
          ['set-cookie', 'seen=1; Path=/; Secure; HttpOnly; SameSite=Lax'],
        ],
      ])
      const refused = await ask(`${path}?late=error`)
      expect([refused.status, refused.headers.get('content-type')], path).toEqual([
        403,
        'application/json; charset=utf-8',
      ])
      expect(refused.headers.get('x-route'), path).toBe('1')
      // Not the page's: it says that the cookie is for this visitor.
      expect(refused.headers.get('cache-control'), path).toBe('private')
    }
  })

  test('is never kept when it is an error page, whatever the loaders around it set', async () => {
    const failed = await ask('/page?kept&broken', HTML)
    expect([failed.status, await failed.text()]).toEqual([
      500,
      expect.stringContaining('Error</h1>'),
    ])
    expect(failed.headers.get('cache-control')).toBe('no-store')
    expect((await ask('/page?kept', HTML)).headers.get('cache-control')).toBe('public, max-age=60')
  })

  test('of a method the endpoint does not have goes without the `cache` of its rules', async () => {
    expect((await ask('/endpoint')).headers.get('cache-control')).toBe('public, max-age=5')
    const refused = await ask('/endpoint', { method: 'PUT', headers: { origin: 'http://x' } })
    expect([refused.status, refused.headers.get('allow')]).toEqual([405, 'GET'])
    expect(refused.headers.has('cache-control')).toBe(false)
  })
})

test('each cookie goes out, however it was set', async () => {
  const GET = (ctx: RequestContext) => {
    ctx.cookies.set('one', '1')
    ctx.setHeader('Set-Cookie', 'two=2')
    ctx.setHeader('set-cookie', 'three=3')
    return json('ok')
  }
  const app = createHandler({
    manifest,
    routes: [{ id: '/', pattern: '/', layouts: [], endpoint: { GET } }],
  })
  const { headers } = await app(new Request('http://x/'))
  const names = headers.getSetCookie().map((line) => line.split('=')[0])
  expect(names).toEqual(['one', 'two', 'three'])
})

describe('an answer that is copied on its way out', () => {
  const app = createAppHandler({
    manifest,
    routes,
    options: { etag: true, headers: [{ path: '/page', set: { 'cache-control': 'max-age=9' } }] },
    builtins: { etag: etagCode },
  })
  const get = (path: string, init: RequestInit = {}) => app(new Request(`http://x${path}`, init))

  test('has the ETag of what `json()` wrote, also with a header set through `ctx`', async () => {
    const etag = (await get('/endpoint')).headers.get('etag')
    expect(etag).toMatch(/^W\/"/)
    const again = await get('/endpoint', { headers: { 'if-none-match': `${etag}` } })
    expect([again.status, again.headers.get('x-route')]).toEqual([304, '1'])
  })

  test('has the `cache-control` of the config’s `headers` as a HEAD and as a 304 too', async () => {
    const whole = await get('/page', HTML)
    expect(whole.headers.get('cache-control')).toBe('max-age=9')
    const etag = `${whole.headers.get('etag')}`
    const known = await get('/page', { headers: { accept: 'text/html', 'if-none-match': etag } })
    const head = await get('/page', { ...HTML, method: 'HEAD' })
    expect([known.status, known.headers.get('cache-control')]).toEqual([304, 'max-age=9'])
    expect([head.status, head.headers.get('cache-control')]).toEqual([200, 'max-age=9'])
  })
})
