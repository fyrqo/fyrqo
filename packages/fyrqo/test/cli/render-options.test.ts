import { expect, test } from 'bun:test'
import { checkRenderOptions, storeObjectNote } from '../../src/cli/render-options.ts'
import type { RouteDef } from '../../src/router/index.ts'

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
