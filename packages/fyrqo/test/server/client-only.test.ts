import { expect, test } from 'bun:test'
import type { LoadingModule, PageModule, RouteDef } from '#router'
import { createHandler } from '../../src/server/index.ts'
import { island, SSRNode } from '../../src/server/runtime.ts'

const get = (path: string): Request =>
  new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } })

function app(loading?: LoadingModule) {
  let rendered = 0
  const page: PageModule = {
    ssr: false,
    loader: () => ({ points: [1, 2] }),
    // What the compiler produces for `export const ssr = false`.
    default: island('src/routes/chart/+page.tsx', 'Chart', () => {
      rendered++
      return new SSRNode('<canvas></canvas>')
    }) as PageModule['default'],
  }
  const routes: RouteDef[] = [
    { id: '/chart', pattern: '/chart', layouts: [], page, ...(loading ? { loading } : {}) },
  ]
  const manifest = { islands: { 'src/routes/chart/+page.tsx': '/_fyrqo/chart.js' }, loader: '' }
  return { handler: createHandler({ routes, manifest }), rendered: () => rendered }
}

test('ssr = false: never rendered on the server; +loading in its place; data as props', async () => {
  const loading: LoadingModule = { default: () => new SSRNode('<p>Loading…</p>') as never }
  const { handler, rendered } = app(loading)
  const html = await (await handler(get('/chart?x=1'))).text()
  expect(rendered()).toBe(0)
  const island = html.match(/<fyrqo-island[^>]*>.*?<\/fyrqo-island>/)?.[0] ?? ''
  expect(island).toContain('data-s="load" data-u>')
  expect(island).toContain('<p>Loading…</p>')
  // Loader data and params go to the browser; the URL is rebuilt there from `location`.
  expect(island).toContain(
    'data-p="{&quot;params&quot;:{},&quot;data&quot;:{&quot;points&quot;:[1,2]}}"',
  )
})

test('ssr = false without +loading sends an empty island', async () => {
  const html = await (await app().handler(get('/chart'))).text()
  expect(html).toMatch(/data-u><\/fyrqo-island>/)
})

test('island props that JSON cannot carry fail with a message that says what to do', async () => {
  const Isl = island('i', 'Chart', () => new SSRNode('<b></b>'))
  const routes: RouteDef[] = [
    {
      id: '/',
      pattern: '/',
      layouts: [],
      page: { default: () => Isl({ big: 1n } as never) as never },
    },
  ]
  const handler = createHandler({
    routes,
    manifest: { islands: { i: '/i.js' }, loader: '' },
    options: { dev: true },
  })
  const original = console.error
  const logged: string[] = []
  console.error = (...a: unknown[]) => logged.push(a.map(String).join(' '))
  const res = await handler(get('/'))
  console.error = original
  expect(res.status).toBe(500)
  expect(await res.text()).toContain('island &lt;Chart&gt;: its props must be JSON values')
  expect(logged.join('\n')).toContain('BigInt')
})

test('a function inside an island prop is named in a dev warning (JSON drops it without a word)', async () => {
  const Isl = island('i', 'Preview', () => new SSRNode('<b></b>'))
  const data = { pattern: { id: 'a', behavior: () => {} }, list: [{ run() {} }] }
  const routes: RouteDef[] = [
    {
      id: '/',
      pattern: '/',
      layouts: [],
      page: { default: () => Isl({ data } as never) as never },
    },
  ]
  const handler = createHandler({
    routes,
    manifest: { islands: { i: '/i.js' }, loader: '' },
    options: { dev: true },
  })
  const original = console.warn
  const warned: string[] = []
  console.warn = (...a: unknown[]) => warned.push(a.map(String).join(' '))
  const res = await handler(get('/'))
  console.warn = original
  expect(res.status).toBe(200)
  expect(warned.join('\n')).toContain('island <Preview>: data.pattern.behavior is a function')
})
