/**
 * End-to-end: `paginate()` in a server in Duoryn. Each request is asked of the same app on Bun alone too. Skipped without
 * the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/routes/items/+server.ts': `import { paginate, route, s } from 'fyrqo/openapi'
const ITEMS = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, name: 'ü ' + i }))
export const GET = route({
  query: s.object({ cursor: s.string().optional(), limit: s.integer().default(3), q: s.string().optional() }),
}, (_ctx, { query: { cursor, limit } }) => {
  const from = Number(cursor?.slice(3) ?? 0)
  const items = ITEMS.slice(from, from + limit)
  const end = from + limit
  return paginate({ items, cursor: end < ITEMS.length ? 'a&=' + end : null, limit })
})
`,
  'src/routes/fixed/+server.ts': `import { paginate, route, s } from 'fyrqo/openapi'
export const GET = route({
  query: s.object({ cursor: s.string().optional() }),
  responses: { 200: s.page(s.string()) },
}, (_ctx, { query }) => query.cursor === undefined
  ? paginate({ items: ['first'], cursor: 'after-first', limit: 1 })
  : paginate({ items: ['second'], cursor: null, limit: 1 }))
`,
  'src/routes/limits/+server.ts': `import type { RequestContext } from 'fyrqo/server'
import { paginate } from 'fyrqo/openapi'
export function GET(ctx: RequestContext) {
  const limit = Number(ctx.url.searchParams.get('n'))
  ctx.setHeader('x-own', 'yes')
  return paginate({ limit, items: [1, 2], cursor: ctx.url.searchParams.get('to') })
}
`,
}

const PATHS = [
  '/items',
  '/items?limit=2&cursor=a%26%3D4&q=%C3%BC+x&q=1',
  '/items?cursor=a%26%3D6',
  '/items?q=%zz&limit=7',
  '/items?limit=x',
  '/items?limit=0',
  '/fixed',
  '/fixed?cursor=after-first',
  ...['2', '3', '1', '0', '-1', '2.5', 'x', '1e300', '9007199254740991', ''].map(
    (n) => `/limits?n=${n}&to=%3C%3E%22%0A`,
  ),
  '/limits?n=5',
  '/limits?to=&n=5',
  '/limits?&&to=a&to=b&n=5&limit=1&limit=2&cursor=x',
]

describe.skipIf(!hasDuoryn)('paginate(), in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Awaited<ReturnType<typeof app.serve>>
  beforeAll(async () => {
    app = bothServers('duoryn-paged', FILES)
    both = await app.serve('paged', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all of them', () => {
    expect(both.log).toMatch(/Duoryn answers GET \/\w+, GET \/\w+, GET \/\w+/)
    expect(both.log).not.toContain('JavaScript answers')
  })
  for (const path of PATHS)
    test(path, async () => {
      const init = { headers: { 'accept-encoding': 'identity' } }
      const [alone, duo] = await Promise.all(
        [both.alone, both.duo].map((url) => got(url, path, init)),
      )
      expect(duo).toEqual(alone)
    })
})
