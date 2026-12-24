/**
 * `ctx.path` (RFC 0045 §1): the path routes and their rules are chosen by, the same for each address of a page. The
 * cases of `crates/fyrqo/tests/fixtures/ctx-path.json` hold the Rust runtime to it too (`crates/fyrqo/tests/ctx_path.rs`).
 */
import { describe, expect, test } from 'bun:test'
import * as resolve from '#i18n/resolve'
import fixture from '../../../../crates/fyrqo/tests/fixtures/ctx-path.json'
import type { RouteDef } from '../../src/router/index.ts'
import { pathRules } from '../../src/router/rules.ts'
import { type AppOptions, createHandler, type Hooks } from '../../src/server/handler.ts'

const answer = (ctx: { path: string }): Response => new Response(ctx.path)
const route = (pattern: string, endpoint: RouteDef['endpoint'] = { GET: answer }): RouteDef => ({
  id: pattern,
  pattern,
  layouts: [],
  endpoint,
})
const app = (options: AppOptions, hooks?: Hooks, routes?: RouteDef[]) =>
  createHandler({
    manifest: { islands: {}, loader: '' },
    routes: routes ?? ['/', '/pricing', '/teams/[id]'].map((pattern) => route(pattern)),
    options,
    i18n: resolve,
    ...(hooks ? { hooks } : {}),
  })
const at = (address: string): Request => new Request(new URL(address, 'http://site.test'))

describe('ctx.path is the path the route is found by', () => {
  // As the build writes them: JSON.
  const apps: { name: string; options: AppOptions; cases: string[][] }[] = JSON.parse(
    JSON.stringify(fixture),
  )
  for (const { name, options, cases } of apps)
    test(name, async () => {
      const seen: string[] = []
      const h = app(options, {
        handle: ({ ctx, resolve }) => {
          seen.push(ctx.path)
          return resolve(ctx)
        },
      })
      for (const [address = '', path = ''] of cases) {
        const res = await h(at(address))
        expect([address, seen.pop()]).toEqual([address, path])
        if (res.status === 200) expect([address, await res.text()]).toEqual([address, path])
      }
    })
})

test('hooks, guards and handlers have it, a page nobody has too', async () => {
  const seen: string[] = []
  const see = (who: string) => (ctx: { path: string }) => {
    seen.push(`${who} ${ctx.path}`)
  }
  const h = app({}, { before: [see('before')], after: [({ ctx }) => see('after')(ctx)] }, [
    route('/a', {
      guard: (ctx) => {
        see('guard')(ctx)
        return true
      },
      GET: answer,
    }),
  ])
  expect(await (await h(at('/%61'))).text()).toBe('/a')
  expect(seen).toEqual(['before /a', 'guard /a', 'after /a'])
})

test('it follows a `handle` that sends the request to another route', async () => {
  const h = app(
    {},
    {
      handle: ({ ctx, resolve }) => {
        ctx.url.pathname = '/pricing'
        return resolve(ctx)
      },
    },
  )
  expect(await (await h(at('/old-prices'))).text()).toBe('/pricing')
})

test('and one that passes a context of its own: the rules of that route hold', async () => {
  const rules = pathRules({ '/pricing': { cache: 'private, max-age=7' } })
  const to = (address: URL): URL => new URL('/pricing', address)
  const handles: NonNullable<Hooks['handle']>[] = [
    ({ ctx, resolve }) => resolve({ ...ctx, url: to(ctx.url) }),
    ({ ctx, resolve }) => resolve(Object.create(ctx, { url: { value: to(ctx.url) } })),
  ]
  for (const handle of handles) {
    const res = await app({ rules }, { handle })(at('/old-prices'))
    expect([await res.text(), res.headers.get('cache-control')]).toEqual([
      '/pricing',
      'private, max-age=7',
    ])
  }
})

test('the copy for everybody is rendered with it', async () => {
  const h = app({}, undefined, [route('/a', { revalidate: 60, GET: answer })])
  expect(await (await h(at('/%61'))).text()).toBe('/a')
})
