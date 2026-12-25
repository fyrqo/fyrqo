/**
 * `revalidate.query` (RFC 0045 §6): the query parameters that make a copy of their own. The cases of
 * `crates/fyrqo/tests/fixtures/cache-query.json` hold the Rust runtime to it too (`crates/fyrqo/tests/cache_query.rs`).
 */
import { describe, expect, test } from 'bun:test'
import * as resolve from '#i18n/resolve'
import type { I18nOptions } from '#spec'
import fixture from '../../../../crates/fyrqo/tests/fixtures/cache-query.json'
import { varyByQuery } from '../../src/adapters/netlify/vary.ts'
import type { PageModule, RevalidateOptions, RouteDef } from '../../src/router/index.ts'
import { pathRules } from '../../src/router/rules.ts'
import type { App } from '../../src/server/app-types.ts'
import type { CacheEntry } from '../../src/server/cache.ts'
import { createHandler, revalidatePath } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

type Step = { get: string; state: string; search: string } | { forget: string }

const manifest = { islands: {}, loader: '' }
const at = (address: string, headers: Record<string, string> = {}): Request =>
  new Request(new URL(address, 'http://site.test'), { headers })
const state = (response: Response): string | null => response.headers.get('x-fyrqo-cache')

/** `/news`, an endpoint that answers what it sees of the address. */
const endpoint = (revalidate?: RevalidateOptions): RouteDef => ({
  id: '/news',
  pattern: '/news',
  layouts: [],
  endpoint: {
    GET: ({ url }) => Response.json(url.search),
    ...(revalidate ? { revalidate } : {}),
  },
})

/** `/news`, a page that shows `ctx.url.search`, `ctx.search` and how often it was rendered. */
function news(page: Partial<PageModule>, app: Partial<App> = {}) {
  let renders = 0
  const route: RouteDef = {
    id: '/news',
    pattern: '/news',
    layouts: [],
    page: {
      loader: ({ url, search }) => JSON.stringify([url.search, search, ++renders]),
      default: ({ data }) => new SSRNode(`<main>${data}</main>`) as never,
      ...page,
    },
  }
  return createHandler({ routes: [route], manifest, ...app })
}
const shown = async (response: Response): Promise<unknown> =>
  JSON.parse(/<main>(.*)<\/main>/.exec(await response.text())?.[1] ?? 'null')

describe('a copy counts the parameters its route names', () => {
  // As the build writes them: JSON.
  const cases: { name: string; query: string[] | null; steps: Step[] }[] = JSON.parse(
    JSON.stringify(fixture),
  )
  for (const { name, query, steps } of cases) {
    const revalidate = { after: 60, tags: [], ...(query ? { query } : {}) }
    const apps = {
      'its own rule': createHandler({ routes: [endpoint(revalidate)], manifest }),
      "the config's rule": createHandler({
        routes: [endpoint()],
        manifest,
        options: { rules: pathRules({ '/news': { revalidate } }) },
      }),
    }
    for (const [rule, handler] of Object.entries(apps))
      test(`${name}, by ${rule}`, async () => {
        for (const step of steps) {
          if ('forget' in step) {
            await revalidatePath(step.forget)
            continue
          }
          const response = await handler(at(step.get))
          expect([step.get, state(response), await response.json()]).toEqual([
            step.get,
            step.state,
            step.search,
          ])
        }
      })
  }
})

/** A schema with `page` (1 without it) and `ref`; `strict` gives a 400 for a page that is no number. */
const parseSearch: App['parseSearch'] = (_schema, params, strict) => {
  const page = Number(params.get('page') ?? 1)
  if (strict && Number.isNaN(page)) return { response: new Response('bad', { status: 400 }) }
  return { value: { page, ref: params.get('ref') ?? 'none' } }
}

test('ctx.search of a copy is made of the parameters that name it', async () => {
  const handler = news({ search: {}, revalidate: { after: 60, query: ['page'] } }, { parseSearch })
  const first = await handler(at('/news?ref=mail&page=2'))
  expect(await shown(first)).toEqual(['?page=2', { page: 2, ref: 'none' }, 1])
  // The request that the client router sends for the page gets the same copy.
  const next = await handler(at('/news?page=2&ref=chat', { 'x-fyrqo-nav': '1' }))
  expect([state(next), await shown(next)]).toEqual([
    'HIT',
    ['?page=2', { page: 2, ref: 'none' }, 1],
  ])
  // In dev too, where nothing is kept.
  const dev = news(
    { search: {}, revalidate: { after: 60, query: ['page'] } },
    { parseSearch, options: { dev: true } },
  )
  expect(await shown(await dev(at('/news?ref=mail&page=2')))).toEqual([
    '?page=2',
    { page: 2, ref: 'none' },
    1,
  ])
})

test('a visitor whose parameters the schema refuses gets the 400, whatever copy there is', async () => {
  const handler = news(
    { search: {}, revalidate: { after: 60, query: [] } },
    { parseSearch, options: { invalidSearch: '400' } },
  )
  expect((await handler(at('/news'))).status).toBe(200)
  expect((await handler(at('/news?page=x'))).status).toBe(400)
  expect(state(await handler(at('/news?page=2')))).toBe('HIT')
})

test('where the named parameters alone do not match the schema, each visitor gets a render of their own', async () => {
  const needsRef: App['parseSearch'] = (_schema, params) => {
    const ref = params.get('ref')
    return ref ? { value: { ref } } : { response: new Response('bad', { status: 400 }) }
  }
  const handler = news(
    { search: {}, revalidate: { after: 60, query: ['page'] } },
    { parseSearch: needsRef },
  )
  const [one, two] = [await handler(at('/news?ref=a')), await handler(at('/news?ref=b'))]
  expect([state(one), await shown(one)]).toEqual([null, ['?ref=a', { ref: 'a' }, 1]])
  expect([state(two), await shown(two)]).toEqual([null, ['?ref=b', { ref: 'b' }, 2]])
})

test('revalidatePath() with a query clears the copies of that address in each language', async () => {
  const i18n: I18nOptions = {
    source: 'en',
    locales: [{ code: 'en' }, { code: 'es' }],
    ...JSON.parse(
      '{"routing":"prefix-except-source","detect":["url"],"cookie":false,"catalogs":{}}',
    ),
  }
  const handler = createHandler({
    routes: [endpoint({ after: 60, query: ['page'] })],
    manifest,
    options: { i18n },
    i18n: resolve,
  })
  const addresses = ['/news?page=2', '/es/news?page=2', '/es/news?page=3']
  const states = async () =>
    Promise.all(addresses.map(async (address) => state(await handler(at(address)))))
  expect(await states()).toEqual(['MISS', 'MISS', 'MISS'])
  await revalidatePath('/news?utm_source=x&page=2')
  expect(await states()).toEqual(['MISS', 'MISS', 'HIT'])
})

test("the build's copy answers an address whose parameters do not count", async () => {
  const built: CacheEntry = { body: 'built', status: 200, headers: [], time: Date.now() }
  const handler = news({ revalidate: { after: 60, query: ['page'] } }, { seed: { '/news': built } })
  expect(await (await handler(at('/news?utm_source=x'))).text()).toBe('built')
  expect(await shown(await handler(at('/news?page=2')))).toEqual(['?page=2', {}, 1])
})

test('two at once with other parameters that do not count wait for one render', async () => {
  const handler = news({ revalidate: { after: 60, query: ['page'] } })
  const both = await Promise.all([handler(at('/news?a=1')), handler(at('/news?b=1'))])
  expect(await Promise.all(both.map(shown))).toEqual([
    ['', {}, 1],
    ['', {}, 1],
  ])
})

describe("Netlify's cache", () => {
  const vary = async (query: string[] | undefined, address: string) => {
    const handler = news({ revalidate: { after: 60, ...(query ? { query } : {}) } })
    const { headers } = await handler(at(address), { varyByQuery })
    return [headers.get('netlify-vary'), headers.get('cache-control')]
  }
  const open = 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400'

  test('is told which parameters count', async () => {
    expect(await vary(['page', 'sort'], '/news?x=1&page=2')).toEqual(['query=page|sort', open])
    expect(await vary([], '/news?x=1')).toEqual(['query=fyrqo-no-query', open])
    // Without `query` it keeps a copy for each query string, as before.
    expect(await vary(undefined, '/news?x=1')).toEqual([null, open])
  })

  test('is told of a parameter once', async () => {
    expect(await vary(['page', 'sort', 'page'], '/news?page=2')).toEqual(['query=page|sort', open])
    // With `query` routing the language is one of them, also where the app has listed it.
    const i18n: I18nOptions = {
      source: 'en',
      locales: [{ code: 'en' }, { code: 'es' }],
      ...JSON.parse(
        '{"routing":"query","queryParam":"lang","detect":["url"],"cookie":false,"catalogs":{}}',
      ),
    }
    const handler = createHandler({
      routes: [endpoint({ after: 60, query: ['lang', 'page'] })],
      manifest,
      options: { i18n },
      i18n: resolve,
    })
    const { headers } = await handler(at('/news?lang=es'), { varyByQuery })
    expect(headers.get('netlify-vary')).toBe('query=lang|page')
  })

  test('keeps no copy of an address that it could read in another way than the app', async () => {
    for (const address of ['/news?page=1&page=2', '/news?%70age=2'])
      expect(await vary(['page'], address)).toEqual([null, 'private, no-cache'])
    // Of a parameter that does not count, no spelling matters.
    expect(await vary(['page'], '/news?x=1&x=2&%78=3')).toEqual(['query=page', open])
  })

  test('is not told of a name the header has no way to write', async () => {
    expect(await vary(['page|sort'], '/news?page=1')).toEqual([null, open])
  })
})
