import { describe, expect, test } from 'bun:test'
import { parseSearch, s } from '@fyrqo/openapi'
import type { PageModule } from '@fyrqo/router'
import { createHandler, json } from '../src/index.ts'

const manifest = { islands: {}, loader: '' }
const search = s.object({
  page: s.integer().min(1).default(1),
  q: s.string().optional(),
  tag: s.array(s.string()).optional(),
})

function app(invalidSearch?: 'defaults' | '400') {
  const seen: unknown[] = []
  const page: PageModule = {
    search,
    loader: (ctx) => {
      seen.push(ctx.search)
      return null
    },
    default: (props) => `<p>${JSON.stringify((props as { search?: unknown }).search)}</p>` as never,
  }
  const handler = createHandler({
    routes: [
      { id: 'p', pattern: '/p', page, layouts: [] },
      {
        id: 'api',
        pattern: '/api',
        layouts: [],
        endpoint: { search, GET: (ctx) => json(ctx.search) },
      },
      { id: 'plain', pattern: '/plain', layouts: [], endpoint: { GET: (ctx) => json(ctx.search) } },
    ],
    manifest,
    parseSearch,
    ...(invalidSearch ? { options: { invalidSearch } } : {}),
  })
  return { handler, seen }
}

const call = async (handler: (r: Request) => Promise<Response>, path: string) => {
  const res = await handler(new Request(`http://localhost${path}`))
  return { status: res.status, body: (await res.json()) as unknown }
}

describe('search', () => {
  test('parsed into ctx.search: coerced, defaults applied, arrays repeated', async () => {
    const { handler } = app()
    expect(await call(handler, '/api?page=3&q=x&tag=a&tag=b&other=1')).toEqual({
      status: 200,
      body: { page: 3, q: 'x', tag: ['a', 'b'] },
    })
    expect(await call(handler, '/api')).toEqual({ status: 200, body: { page: 1 } })
    // No schema: `{}` (url.searchParams has everything).
    expect(await call(handler, '/plain?a=1')).toEqual({ status: 200, body: {} })
  })

  test("'defaults' (the default): bad keys are dropped and their defaults applied", async () => {
    const { handler } = app()
    expect(await call(handler, '/api?page=0&q=ok')).toEqual({
      status: 200,
      body: { page: 1, q: 'ok' },
    })
    expect(await call(handler, '/api?page=abc')).toEqual({ status: 200, body: { page: 1 } })
  })

  test("'400': a problem response, like route()", async () => {
    const { handler } = app('400')
    const res = await handler(new Request('http://localhost/api?page=0'))
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toBe('application/problem+json')
    expect(await res.json()).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request is invalid.',
      errors: [{ path: '/search/page', message: 'At least 1' }],
    })
  })

  test('pages get it as ctx.search in loaders and props.search', async () => {
    const { handler, seen } = app()
    const res = await handler(
      new Request('http://localhost/p?page=2', { headers: { accept: 'text/html' } }),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('&lt;p&gt;{&quot;page&quot;:2}')
    expect(seen).toEqual([{ page: 2 }])
  })

  test('a route with `search` but no parser fails loudly', async () => {
    const handler = createHandler({
      routes: [
        { id: 'api', pattern: '/api', layouts: [], endpoint: { search, GET: () => json(1) } },
      ],
      manifest,
    })
    const res = await handler(new Request('http://localhost/api'))
    expect(res.status).toBe(500)
  })
})
