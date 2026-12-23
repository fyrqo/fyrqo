import { expect, test } from 'bun:test'
import {
  checkRenderOptions,
  outerCacheNotes,
  serverCachedNotes,
  storeObjectNote,
} from '../../src/cli/render-options.ts'
import { route as operation } from '../../src/openapi/route.ts'
import type { RouteDef } from '../../src/router/index.ts'
import { pathRules } from '../../src/router/rules.ts'

const route = (pattern: string, mod: Partial<RouteDef>): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  ...mod,
})

test('`export const entries` fails the build, pointing to `prerender = { entries }`', () => {
  const page = { default: () => null, prerender: true, entries: () => [] }
  expect(() =>
    checkRenderOptions([route('/p/[id]', { page: page as never })], {}, () => {}),
  ).toThrow('`export const prerender = { entries: () => [...] }`')
})

test('what a host cannot do is a warning naming the route; the build goes on', () => {
  const warned: string[] = []
  const routes = [
    route('/news', { page: { default: () => null as never, revalidate: { every: 60 } } }),
    route('/api/hook', { endpoint: { POST: () => new Response(), revalidate: 60 } }),
  ]
  checkRenderOptions(routes, { serverless: 'vercel' }, (m) => warned.push(m))
  expect(warned).toEqual([
    expect.stringContaining(
      '/news: `revalidate.every` needs a server that keeps time, and vercel has none',
    ),
    expect.stringContaining('/api/hook: `revalidate` applies to GET answers'),
  ])
  const statics: string[] = []
  checkRenderOptions(routes, { static: true }, (m) => statics.push(m))
  expect(statics).toEqual([
    expect.stringContaining('/news: `revalidate` needs a server'),
    expect.stringContaining('/api/hook'),
  ])
  expect(storeObjectNote({ store: { get() {}, set() {}, delete() {} } })).toContain('createApp')
  expect(storeObjectNote({ store: { driver: 'memory' } })).toBeUndefined()
})

/** A module that turns a plugin off (its key is not in the types of an app without it). */
const without = <T extends object>(mod: T, plugin: string): T =>
  Object.assign({}, mod, { rules: { [plugin]: null } })

test('the build names the routes only the server caches, and what to write when their answer is for everybody', () => {
  const page = { default: () => null as never, revalidate: 60 }
  const GET = () => new Response()
  const guard = () => true
  const before = [() => undefined]
  const routes = [
    route('/open', { page }),
    route('/own', { page: { ...page, guard } }),
    route('/under', { page, layouts: [{ default: () => null as never, guard }] }),
    route('/data', { endpoint: { GET, revalidate: 60, before } }),
    // An endpoint's layouts are not rendered, but their hooks run.
    route('/below', {
      endpoint: { GET, revalidate: { after: 5, stale: false } },
      ruleLayouts: [{ default: () => null as never, before }],
    }),
    route('/both', { page: { ...page, guard }, endpoint: { GET, revalidate: 60 } }),
    route('/said', { page: { ...page, guard, cache: 'public, max-age=5' } }),
    route('/plain', { page: { default: () => null as never, guard } }),
    // Kept until it is invalidated: other caches ask each time, whatever it says.
    route('/tagged', { page: { ...page, guard, revalidate: { tags: ['news'] } } }),
  ]
  const day =
    "`export const cache = 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400'`"
  expect(serverCachedNotes(routes, {})).toEqual([
    expect.stringMatching(/^\[fyrqo\] \/own, \/under, GET \/data, \/both: /),
    expect.stringMatching(
      /^\[fyrqo\] GET \/below: .*`export const cache = 'public, max-age=0, s-maxage=5'`/,
    ),
  ])
  expect(serverCachedNotes(routes, {})[0]).toContain(day)
  expect(serverCachedNotes(routes, {})[0]).toContain('`Cache-Control: private, no-cache`')
  // The app's hooks, a plugin's, and a credential every operation needs cover the open ones too.
  const open = routes.slice(0, 1)
  expect(serverCachedNotes(open, { before })).toHaveLength(1)
  expect(serverCachedNotes(open, { before: [] })).toEqual([])
  const plugins = [{ name: 'gate', before: () => undefined }]
  expect(serverCachedNotes(open, { plugins })).toHaveLength(1)
  expect(serverCachedNotes(open, { plugins: [{ name: 'adds' }] })).toEqual([])
  const off = without(page, 'gate')
  expect(serverCachedNotes([route('/off', { page: off })], { plugins })).toEqual([])
  const api = route('/api', { endpoint: { GET, revalidate: 60 } })
  expect(serverCachedNotes([api, ...open], { security: ['bearer'] })).toEqual([
    expect.stringContaining('] GET /api: '),
  ])
  const free = { GET: operation({ security: [] }, GET), revalidate: 60 }
  expect(serverCachedNotes([route('/free', { endpoint: free })], { security: ['key'] })).toEqual([])
  // A path rule of the config may say it for them all.
  const paths = pathRules({ '/**': { cache: 'public, max-age=5' } })
  expect(serverCachedNotes(routes, { before }, paths)).toEqual([])
})

test('the build warns when a cache in front of the app would give guarded answers to everybody', () => {
  const view = { default: () => null as never }
  const GET = () => new Response()
  const guard = () => true
  const cache = 'public, max-age=60'
  const admin = { ...view, guard }
  const routes = [
    route('/open', { page: view }),
    route('/own', { page: { ...view, guard } }),
    route('/data', { endpoint: { GET, guard } }),
    route('/under', {
      page: view,
      layouts: [view, admin],
      layoutIds: ['+layout', 'admin/+layout'],
    }),
    // Said beside the guard or below it: for these routes.
    route('/meant', { page: { ...view, guard, cache } }),
    route('/below', { page: { ...view, cache }, layouts: [admin] }),
    route('/private', {
      page: view,
      layouts: [{ ...admin, rules: { cache: 'private, no-cache' } }],
    }),
  ]
  expect(outerCacheNotes(routes)).toEqual([])
  const notes = outerCacheNotes(routes, pathRules({ '/**': { cache } }))
  expect(notes).toHaveLength(1)
  expect(notes[0]).toStartWith('[fyrqo] warning: /own, GET /data, /under: ')
  expect(notes[0]).toContain(
    "`Cache-Control: public, max-age=60` from `rules['/**']` in the config",
  )
  for (const asks of ['no-cache', 'public, max-age=0, must-revalidate', 'private, max-age=60'])
    expect(outerCacheNotes(routes, pathRules({ '/**': { cache: asks } }))).toEqual([])
  expect(outerCacheNotes(routes, pathRules({ '/**': { cache: 'public' } }))).toHaveLength(1)
  // A layout further out than the guard is outside of it, one in between two guards of the inner one.
  const outer = { ...view, rules: { cache } }
  const layouts = [admin, outer, admin]
  const ids = ['+layout', 'shop/+layout', 'shop/orders/+layout']
  const inner = route('/shop/orders', { page: view, layouts, layoutIds: ids })
  const shop = route('/shop', { page: view, layouts: layouts.slice(0, 2), layoutIds: ids })
  expect(outerCacheNotes([inner, shop])).toEqual([
    expect.stringMatching(/warning: \/shop\/orders: .* from `shop\/\+layout` a cache/),
  ])
})

test('the same warning for a `Cache-Control` in the `headers` of the config', () => {
  const guard = () => true
  const view = { default: () => null as never, guard }
  const own = 'private, no-cache'
  const routes = [
    route('/open', { page: { default: view.default } }),
    // They replace the `cache` of a page, and that of an endpoint only where it has none.
    route('/own', { page: { ...view, cache: own } }),
    route('/users/[id]', { endpoint: { GET: () => new Response(), guard } }),
    route('/kept', { endpoint: { GET: () => new Response(), guard, cache: own } }),
    route('/said', { page: { ...view, rules: { headers: { 'Cache-Control': own } } } }),
  ]
  const says = (rules: Record<string, string>): string[] =>
    outerCacheNotes(routes, undefined, [
      { path: '/*', set: { 'x-frame-options': 'DENY' } },
      ...Object.entries(rules).map(([path, value]) => ({ path, set: { 'Cache-Control': value } })),
    ])
  expect(says({})).toEqual([])
  const [note, ...more] = says({ '/*': 'public, max-age=60' })
  expect(more).toEqual([])
  expect(note).toStartWith('[fyrqo] warning: /own, GET /users/[id]: ')
  expect(note).toContain('from the `headers` for `/*` in the config a cache in front')
  // One for the paths themselves is meant for them, and a later one wins.
  expect(says({ '/own': 'public, max-age=60', '/users/*': 'max-age=60' })).toEqual([])
  expect(says({ '/*': 'public, max-age=60', '/own': own, '/users': 'no-store' })).toEqual([])
})
