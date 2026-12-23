import { describe, expect, test } from 'bun:test'
import { ErrorBoundary } from '#core'
import type { Boundary, ErrorModule, LayoutModule, PageModule, RouteDef } from '#router'
import { createHandler, error, notFound, redirect } from '../../src/server/index.ts'
import { type RenderContext, renderToString, SSRNode } from '../../src/server/runtime.ts'

const rctx = (): RenderContext => ({ resolveIsland: () => undefined, islands: [], dev: false })

const manifest = { islands: {}, loader: '' }
const get = (path: string, accept = 'text/html'): Request =>
  new Request(`http://localhost${path}`, { headers: { accept } })

const layout = (name: string): LayoutModule => ({
  default: (p) =>
    new SSRNode(`<${name}>${(p.children as unknown as SSRNode).t}</${name}>`) as never,
})
const errorPage = (label: string): ErrorModule => ({
  default: (p) =>
    new SSRNode(`${label}:${p.status}:${p.message}${p.stack ? ':stack' : ''}`) as never,
  head: (ctx) => ({ title: `${label} ${ctx.data.status}` }),
})
const root = layout('root')
const docs = layout('docs')
const rootError: Boundary = { page: errorPage('root-error'), layouts: [root] }
const docsError: Boundary = { page: errorPage('docs-error'), layouts: [root, docs] }
const docs404: Boundary = { page: errorPage('docs-404'), layouts: [root, docs] }

function app(page: PageModule, extra: Partial<RouteDef> = {}, dev = false) {
  const routes: RouteDef[] = [
    {
      id: 'docs/[slug]',
      pattern: '/docs/[slug]',
      page,
      layouts: [root, docs],
      error: docsError,
      notFound: docs404,
      ...extra,
    },
    {
      id: '/',
      pattern: '/',
      page: { default: () => 'home' as never },
      layouts: [root],
      error: rootError,
    },
  ]
  return createHandler({
    routes,
    fallbacks: [
      { id: 'docs', pattern: '/docs', error: docsError, notFound: docs404 },
      { id: '/', pattern: '/', error: rootError },
    ],
    manifest,
    options: { dev },
  })
}

describe('error pages', () => {
  test('a filter that selects a concrete dynamic page preserves HTML errors', async () => {
    const handler = app({
      default: () => {
        throw notFound()
      },
    })
    const platform = { env: { FYRQO_ROUTES_INCLUDE: '/docs/a' } }
    for (const path of ['/docs/a', '/docs/other']) {
      const res = await handler(get(path), platform)
      expect(res.status).toBe(404)
      expect(res.headers.get('content-type')).toContain('text/html')
      expect(await res.text()).toContain('docs-404:404')
    }
    const res = await handler(get('/docs/a', 'application/json'), platform)
    expect(res.headers.get('content-type')).toBe('application/problem+json')
  })

  test('nobody keeps the 404 of an address no route has: the next release may have it', async () => {
    const handler = app({
      default: () => 'x' as never,
      loader: () => {
        throw notFound()
      },
    })
    const cache = async (path: string, accept?: string) =>
      (await handler(get(path, accept))).headers.get('cache-control')
    expect(await cache('/_fyrqo/styles-old.css', 'text/css,*/*;q=0.1')).toBe('no-store')
    expect(await cache('/_fyrqo/styles-old.css')).toBe('no-store')
    // A route's own 404 as JSON is the app's to keep or not.
    expect(await cache('/docs/a', 'application/json')).toBeNull()
  })

  test('a thrown error(…) renders the nearest +error inside its layouts', async () => {
    const res = await app({
      default: () => 'x' as never,
      loader: () => {
        throw error(403, 'Members only')
      },
    })(get('/docs/a'))
    expect(res.status).toBe(403)
    const html = await res.text()
    expect(html).toContain('<root><docs>docs-error:403:Members only</docs></root>')
    expect(html).toContain('<title>docs-error 403</title>')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  test('notFound() prefers the nearest +404', async () => {
    const res = await app({
      default: () => 'x' as never,
      loader: () => {
        throw notFound('No such doc')
      },
    })(get('/docs/missing'))
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('docs-404:404:No such doc')
  })

  test('unmatched URLs use the deepest matching folder', async () => {
    const page: PageModule = { default: () => 'x' as never }
    const a = await app(page)(get('/docs/a/b/c'))
    expect(a.status).toBe(404)
    expect(await a.text()).toContain('<root><docs>docs-404:404:Not found</docs></root>')
    const b = await app(page)(get('/elsewhere'))
    expect(await b.text()).toContain('<root>root-error:404:Not found</root>')
  })

  test('crashes hide the message in production and show it with the stack in dev', async () => {
    const crash: PageModule = {
      default: () => {
        throw new Error('secret detail')
      },
    }
    const original = console.error
    console.error = () => {}
    try {
      const prod = await (await app(crash)(get('/docs/a'))).text()
      expect(prod).toContain('docs-error:500:Something went wrong')
      expect(prod).not.toContain('secret detail')
      const dev = await (await app(crash, {}, true)(get('/docs/a'))).text()
      expect(dev).toContain('docs-error:500:secret detail:stack')
    } finally {
      console.error = original
    }
  })

  test('headers set before the error are kept; thrown redirects keep them too', async () => {
    const res = await app({
      default: () => 'x' as never,
      loader: (ctx) => {
        ctx.setHeader('set-cookie', 'a=1')
        throw error(401, 'Sign in')
      },
    })(get('/docs/a'))
    expect(res.headers.get('set-cookie')).toBe('a=1')
    const moved = await app({
      default: () => 'x' as never,
      loader: (ctx) => {
        ctx.setHeader('set-cookie', 'b=2')
        throw redirect('/login')
      },
    })(get('/docs/a'))
    expect(moved.status).toBe(303)
    expect(moved.headers.get('location')).toBe('/login')
    expect(moved.headers.get('set-cookie')).toBe('b=2')
  })

  test('a failing layout falls back to the error page alone, then to plain HTML', async () => {
    const original = console.error
    console.error = () => {}
    try {
      const brokenLayout: LayoutModule = {
        default: () => {
          throw new Error('layout broke')
        },
      }
      const page: PageModule = {
        default: () => 'x' as never,
        loader: () => {
          throw error(418, 'teapot')
        },
      }
      const alone = await app(page, {
        error: { page: errorPage('bare'), layouts: [brokenLayout] },
      })(get('/docs/a'))
      expect(alone.status).toBe(418)
      const html = await alone.text()
      expect(html).toContain('bare:418:teapot')
      expect(html).not.toContain('<root>')
      const brokenPage: ErrorModule = {
        default: () => {
          throw new Error('error page broke')
        },
      }
      const plain = await app(page, { error: { page: brokenPage, layouts: [] } })(get('/docs/a'))
      expect(plain.status).toBe(418)
      expect(await plain.text()).toContain('<h1>418</h1><p>teapot</p>')
    } finally {
      console.error = original
    }
  })

  test('non-HTML requests get JSON errors', async () => {
    const res = await app({
      default: () => 'x' as never,
      loader: () => {
        throw error(422, 'Bad input')
      },
    })(get('/docs/a', 'application/json'))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ status: 422, detail: 'Bad input' })
  })

  test('without any error page, a plain page is returned', async () => {
    const res = await createHandler({ routes: [], manifest })(get('/nothing'))
    expect(res.status).toBe(404)
    expect(await res.text()).toContain('<h1>404</h1>')
  })
})

describe('ErrorBoundary on the server', () => {
  test('renders the fallback when children throw', () => {
    const html = renderToString(
      () =>
        ErrorBoundary({
          fallback: (e) => `fallback: ${(e as Error).message}`,
          get children(): string {
            throw new Error('nope')
          },
        }),
      rctx(),
    )
    expect(html).toBe('fallback: nope')
  })

  test('catches errors from lazy children', () => {
    const html = renderToString(
      () =>
        ErrorBoundary({
          fallback: 'safe',
          get children() {
            return () => {
              throw new Error('later')
            }
          },
        }),
      rctx(),
    )
    expect(html).toBe('safe')
  })
})
