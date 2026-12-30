/**
 * End-to-end: functions of an app that take a part of the context, `bearer(ctx.request)` and `themeOf(ctx.cookies)`, and
 * all headers and parameters as values, in a server in Duoryn. The app on Bun alone answers the same. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const LIB = `import type { Cookies, Session } from 'fyrqo/router'
import { error, type RequestContext } from 'fyrqo/server'
export const bearer = (request: Request): string | null => request.headers.get('authorization')?.slice(7) ?? null
export function about({ method, headers }: Request) { return method + ' ' + (headers.get('x-a') ?? 'none') }
export const themeOf = (cookies: Cookies) => cookies.get('theme') ?? 'light'
export const remember = (cookies: Cookies, theme: string) => { cookies.set('theme', theme) }
export const userOf = (session: Session) => session.get('user') ?? null
export async function mustBe(session: Session, name: string): Promise<string> {
  const user = userOf(session)
  if (user !== name) throw error(403, 'Not ' + name)
  return user
}
export const agent = (headers: Headers) => headers.get('user-agent')?.split('/')[0] ?? ''
export const named = (headers: Headers, start: string) => [...headers.keys()].filter((name) => name.startsWith(start))
export const sentText = async (request: Request) => (await request.text()).toUpperCase()
export const both = (request: Request, cookies: Cookies, more = 1) => [about(request), themeOf(cookies), more] as const
export const idOf = (params: { id: string }) => Number(params.id)
export const visitor = (ctx: RequestContext) => ctx.session.get('user')
export const whole = (ctx: RequestContext) => about(ctx.request) + themeOf(ctx.cookies)
`
const PARTS = ['cookies', 'params', 'request', 'session', 'url']
const GET: Record<string, string> = {
  bearer: 'json(bearer(request))',
  about: 'json([about(request), about(ctx.request)])',
  theme: 'json(themeOf(cookies))',
  remember: '{ remember(ctx.cookies, "dark"); return json(1) }',
  user: 'json(userOf(session))',
  visitor: 'json(visitor(ctx) ?? null)',
  must: 'json(await mustBe(session, "ada"))',
  agent: 'json([agent(request.headers), named(ctx.request.headers, "x-")])',
  both: 'json([both(request, cookies), both(request, cookies, 2)])',
  whole: 'json(whole(ctx))',
  id: 'json([idOf(params), idOf(ctx.params)])',
  keys: 'json([Object.keys(params), Object.entries(ctx.params), { ...params, more: 1 }, params])',
  headers:
    '{ const all = new Headers(request.headers); all.delete("host"); all.set("x-new", "1"); return json([...all].filter(([name]) => /^(x-|cookie)/.test(name))) }',
  named:
    '{ const name = url.searchParams.get("name") ?? "x-a"; return json([request.headers.get(name), request.headers.has(name)]) }',
  entries:
    'json(Object.fromEntries([...request.headers.entries()].filter(([name]) => name.startsWith("x-"))))',
  iterators:
    '{ const m = new Map([["a", 1], ["b", 1]]); return json([Object.fromEntries(m.entries()), [...new Map(m.entries()).keys()], [...new Set(m.values())], [...request.headers.keys()].includes("host"), Object.fromEntries(url.searchParams.entries())]) }',
  loop: '{ const seen: string[] = []; request.headers.forEach((value, name) => { if (name.startsWith("x-")) seen.push(name + value) }); for (const [name] of request.headers) if (name === "x-a") seen.push(name); return json(seen) }',
}
const endpoint = (
  name: string,
  does: string,
): string => `import { type EndpointHandler, json } from 'fyrqo/server'
import { about, agent, bearer, both, idOf, mustBe, named, remember, themeOf, userOf, visitor, whole } from '../../../lib/parts.ts'
export const GET: EndpointHandler<'/${name}/[id]'> = async (ctx) => {
  const { ${PARTS.filter((part) => new RegExp(`(?<!\\w\\.)\\b${part}\\b`).test(does)).join(', ')} } = ctx
  ${does.startsWith('{') ? does.slice(1, -1) : `return ${does}`}
}
`
const FILES = {
  'src/env.d.ts':
    "declare module 'fyrqo/router' { interface SessionData { user: string } }\nexport {}\n",
  'src/lib/parts.ts': LIB,
  'src/routes/in/+server.ts':
    "import { type EndpointHandler, json } from 'fyrqo/server'\nexport const POST: EndpointHandler = ({ session }) => { session.set('user', 'ada'); return json(1) }\n",
  'src/routes/text/+server.ts':
    "import { type EndpointHandler, json } from 'fyrqo/server'\nimport { sentText } from '../../lib/parts.ts'\nexport const POST: EndpointHandler = async ({ request }) => json(await sentText(request))\n",
  'src/routes/page/+page.tsx': `import type { PageProps } from 'fyrqo/router'
import type { RequestContext } from 'fyrqo/server'
import { themeOf, userOf } from '../../lib/parts.ts'
export const loader = ({ cookies, session }: RequestContext) => ({ theme: themeOf(cookies), user: userOf(session) })
export default ({ data }: PageProps<'/page'>) => <p class={data.theme}>{data.user}</p>
`,
  ...Object.fromEntries(
    Object.entries(GET).map(([name, does]) => [
      `src/routes/${name}/[id]/+server.ts`,
      endpoint(name, does),
    ]),
  ),
}

describe.skipIf(!hasDuoryn)('functions that take a part of the context, in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  let session = ''
  beforeAll(async () => {
    app = bothServers('duoryn-context-parts', FILES)
    both = await app.serve('parts', 'plugins: [sessions()],', { SESSION_SECRET: 'x'.repeat(40) })
    const signed = await fetch(`${both.alone}/in`, { method: 'POST' })
    session = signed.headers.getSetCookie()[0]?.split(';')[0] ?? ''
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all but the one that signs in', () => {
    const told = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
    expect(told.match(/^ {2}\/.*$/gm)?.map((line) => line.split(':')[0])).toEqual(['  /in'])
  })
  for (const path of [
    ...Object.keys(GET).map((name) => `/${name}/7%C3%A9`),
    '/named/1?name=X-B',
    '/named/1?name=none',
    '/iterators/1?b=2&a=%C3%A9&b=3',
    '/page',
  ])
    test(path, async () => {
      for (const more of [
        {},
        { authorization: 'Bearer é1', 'x-a': 'one', 'user-agent': 'tool/1' },
        { cookie: `theme=blue; ${session}`, 'x-b': '', 'x-a': 'a, b' },
      ]) {
        const init = { headers: { 'accept-encoding': 'identity', ...more } }
        expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
      }
    })
  test('the body of a request that a function reads', async () => {
    const init = { method: 'POST', body: '"é"', headers: { 'content-type': 'application/json' } }
    expect(await got(both.duo, '/text', init)).toEqual(await got(both.alone, '/text', init))
  })
})
