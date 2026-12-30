/**
 * End-to-end: the ways to take the input that `route()` has checked, in a server in Duoryn. Each request is asked of the
 * same app on Bun alone too. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const SPEC = `{
  params: s.object({ id: s.integer() }),
  query: s.object({ q: s.string().optional(), page: s.integer().default(1) }),
  body: s.object({ title: s.string().min(1), done: s.boolean().optional(), tags: s.array(s.string()), at: s.object({ x: s.number() }) }),
}`

/** Functions that `route()` gets after what it checks. */
const WORKS: Readonly<Record<string, string>> = {
  whole: '(_ctx, input) => json({ ...input.body, id: input.params.id }, { status: 201 })',
  block: `async (ctx, input) => {
  const { title } = input.body
  if (input.query.q === 'none') return json('none', { status: 404 })
  return json([title, input.query.page, input.params.id, ctx.params.id])
}`,
  apart: `(_ctx, input) => {
  const { body, params: { id } } = input
  return json({ title: body.title, id })
}`,
  inside:
    '(_ctx, { body: { title, tags, at: { x } }, params }) => json({ title, tags, x, id: params.id })',
  filled:
    '(_ctx, { body: { done = true }, query: { q = "all", page } }) => json({ done, q, page })',
  renamed: '(_ctx, { body: given, query: { page: n } }) => json([given.tags.length, n])',
  narrowed: `(_ctx, input) => {
  if (input.body.done === undefined) return json('open')
  const inner = input.body.tags.map((tag) => tag + input.params.id)
  return json({ done: input.body.done, inner })
}`,
  taken: `(_ctx, input) => {
  const given_body = 'mine'
  return json([given_body, input.body.title])
}`,
}

/** What goes on in the JavaScript, with the same answers. */
const STAYS: Readonly<Record<string, string>> = {
  handed: '(_ctx, input) => json(Object.keys(input).length)',
  named: `(_ctx, input) => {
  const part = input.body.done ? 'body' : 'query'
  return json(input[part])
}`,
}

const FILES = {
  ...Object.fromEntries(
    Object.entries({ ...WORKS, ...STAYS }).map(([name, code]) => [
      `src/routes/${name}/[id]/+server.ts`,
      `import { route, s } from 'fyrqo/openapi'\nimport { json } from 'fyrqo/server'\nexport const POST = route(${SPEC}, ${code})\n`,
    ]),
  ),
  'src/routes/options/+server.ts': `import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
export const GET = route({}, () => json({ a: 1 }))
export const OPTIONS = route({ security: [] }, async () => new Response(null, { status: 204, headers: { allow: 'GET', 'x-own': 'yes' } }))
`,
}

const BODIES = [
  { title: 'a', tags: ['x', 'y'], at: { x: 1.5 } },
  { title: 'ü', done: false, tags: [], at: { x: -1 }, more: 1 },
  { title: '', tags: [], at: { x: 1 } },
  { title: 'a', tags: 'x', at: {} },
]
const QUERIES = ['/7', '/7?q=none&page=3', '/7?q=&page=x', '/x']

describe.skipIf(!hasDuoryn)('the checked input, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Awaited<ReturnType<typeof app.serve>>
  beforeAll(async () => {
    app = bothServers('duoryn-input', FILES)
    both = await app.serve('input', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program takes it in every way but as a whole', () => {
    const stays = [...both.log.matchAll(/^ {2}\/(\w+)\/\[id\]: line/gm)].map(([, name]) => name)
    expect(stays.sort()).toEqual(Object.keys(STAYS).sort())
    expect(both.log).toMatch(/Duoryn answers .*GET \/options/)
  })
  for (const name of Object.keys({ ...WORKS, ...STAYS }))
    test(name, async () => {
      for (const query of QUERIES)
        for (const body of BODIES) {
          const init = {
            method: 'POST',
            body: JSON.stringify(body),
            headers: { 'content-type': 'application/json' },
          }
          const [alone, duo] = await Promise.all(
            [both.alone, both.duo].map((url) => got(url, `/${name}${query}`, init)),
          )
          expect(duo, `${query} ${init.body}`).toEqual(alone)
        }
    })
  test('a route with `OPTIONS` of its own', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
      const [alone, duo] = await Promise.all(
        [both.alone, both.duo].map((url) => got(url, '/options', { method })),
      )
      const own = (all: typeof alone) => all?.headers.filter(([one]) => one !== 'content-length')
      expect([duo?.status, duo?.body, own(duo)], method).toEqual([
        alone?.status,
        alone?.body,
        own(alone),
      ])
    }
  })
})
