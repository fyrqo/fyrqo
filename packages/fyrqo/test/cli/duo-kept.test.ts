/** For which routes with `revalidate` the program in Duoryn gives out the copies. */
import { expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import { besideKept, keptBy } from '../../src/cli/duo-kept.ts'

const GET = (): Response => new Response('')
const route = (more: Partial<RouteDef>): RouteDef => ({
  id: 'news',
  pattern: '/news',
  layouts: [],
  ...more,
})
const endpoint = { GET, revalidate: { after: 5, tags: ['news'], query: ['page'] } }

test('its copies are known by the rule of the route', () => {
  expect(keptBy({}, route({ endpoint }))).toEqual({
    endpoint: true,
    query: ['page'],
    checks: false,
  })
  const page = { default: () => null, revalidate: 5, search: {} }
  expect(keptBy({}, route({ page }))).toEqual({ endpoint: false, query: undefined, checks: true })
  expect(
    keptBy({ options: { cache: { store: { driver: 'memory' } } } }, route({ page })),
  ).toBeDefined()
})

test('the JavaScript gives them out where the program would not know enough', () => {
  const page = { default: () => null, revalidate: 5 }
  const none: [string, Parameters<typeof keptBy>[0], Partial<RouteDef>][] = [
    ['nothing is kept', {}, { endpoint: { GET } }],
    ['`Accept` decides', {}, { endpoint, page }],
    ['the browser draws it', {}, { page: { ...page, ssr: false } }],
    ['development', { options: { dev: true } }, { endpoint }],
    ['another store', { options: { cache: { store: { driver: 'cloudflare-kv' } } } }, { endpoint }],
    ['a CDN knows the tags', { serverHooks: { cdn: {} } }, { endpoint }],
  ]
  for (const [why, app, more] of none)
    expect([why, keptBy(app, route(more))]).toEqual([why, undefined])
  const hooked = Object.assign(() => new Response(''), { openapi: { before: [() => undefined] } })
  expect(keptBy({}, route({ endpoint: { ...endpoint, GET: hooked } }))).toBeUndefined()
})

test('and the other methods, which make no copies', () => {
  expect(besideKept(route({ endpoint: { ...endpoint, POST: GET, DELETE: GET } }))).toEqual([
    'POST',
    'DELETE',
  ])
  expect(besideKept(route({ page: { default: () => null, action: () => undefined } }))).toEqual([
    'POST',
  ])
})
