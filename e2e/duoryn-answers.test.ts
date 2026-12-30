/**
 * End-to-end: answers whose headers change after they are made, `res.headers.set('x-total', total)`, in an endpoint and in
 * a function that is given the answer, in a server in Duoryn. The app on Bun alone answers the same. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const LIB = `import { json } from 'fyrqo/server'
import type { Cookies } from 'fyrqo/router'
export const SECURE = { 'x-frame-options': 'DENY', 'x-a': 'b' }
export const withCors = (res: Response, origin = '*'): Response => {
  res.headers.set('access-control-allow-origin', origin)
  res.headers.append('vary', 'origin')
  return res
}
export function secured(res: Response): Response {
  if (res.status >= 400) return res
  res.headers.set('x-frame-options', 'DENY')
  res.headers.delete('x-count')
  return res
}
export async function slow(rows: number[]): Promise<Response> {
  const res = json(rows, { status: 201, headers: { 'x-count': String(rows.length) } })
  res.headers.set('x-slow', 'yes')
  return res
}
export const reply = {
  ok: (data: number[]) => withCors(json(data.length)),
  tagged(res: Response, tag: string) { res.headers.set('x-tag', tag); return res },
}
export const themed = (cookies: Cookies): Response => {
  const res = json(1)
  res.headers.set('x-theme', cookies.get('theme') ?? 'none')
  return res
}
`
const GET: Record<string, string> = {
  set: "const res = json({ a: 1 }); res.headers.set('X-A', ' 1 '); return res",
  twice:
    "const res = json(1, { headers: { 'x-a': '0' } }); res.headers.set('x-a', '1'); res.headers.append('x-a', q); return res",
  append:
    "const res = json(1); res.headers.append('vary', 'x-a'); res.headers.append('vary', 'x-b'); return res",
  remove:
    "const res = json(1, { headers: { 'x-a': '0', 'x-b': '1' } }); res.headers.delete('X-A'); return res",
  choice:
    "const res = json(1); if (q) res.headers.set('x-q', q); else res.headers.set('x-none', '1'); return res",
  type: "const res = new Response('a,b'); res.headers.set('content-type', 'text/csv'); return res",
  empty:
    "const res = new Response(null, { status: 204 }); res.headers.set('x-a', q || 'n'); return res",
  loop: "const res = json(1); for (const n of [1, 2, 3]) res.headers.append('x-n', String(n)); return res",
  each: "const res = json(1); ['a', 'b'].forEach((n) => { res.headers.append('x-n', n) }); return res",
  bad: "const res = json(1); res.headers.set('x-a', q); return res",
  cors: 'return withCors(json([1]))',
  corsOf: "return withCors(json([1]), ctx.request.headers.get('origin') ?? '*')",
  corsLast: "const res = json([1]); res.headers.set('x-a', '1'); return withCors(res)",
  both: "return secured(withCors(json([1], { headers: { 'x-count': '1' } })))",
  bothLast: 'const res = json([1], { status: q ? 404 : 200 }); return secured(withCors(res))',
  slow: 'return await slow([1, 2])',
  slowCors: 'return withCors(await slow([1, 2]))',
  slowSet: "const res = await slow([1, 2]); res.headers.set('x-more', '1'); return res",
  reply: 'return reply.ok([1, 2])',
  tagged: "return reply.tagged(json(1), q || 'none')",
  themed: 'return themed(ctx.cookies)',
  status: 'const res = json(1, { status: q ? 201 : 404 }); return json([res.status, res.ok])',
  standard: "const headers = new Headers({ 'x-a': '1' }); return Response.json([1], { headers })",
  standardType:
    "const headers = new Headers({ 'content-type': 'application/ld+json' }); return Response.json([1], { headers, status: 201 })",
  own: "ctx.setHeader('x-a', 'ctx'); const res = json(1); res.headers.set('x-b', '1'); if (q) res.headers.set('x-a', 'res'); return res",
  // Something else has the same answer here, or changes it, and JavaScript answers.
  alias: "const res = json(1); const same = res; same.headers.set('x-a', '1'); return res",
  given: 'const res = json(1); withCors(res); return res',
  handed: 'const res = json(1); const made = withCors(res); return made.ok ? res : made',
  mapped: 'return [json(1)].map((res) => withCors(res))[0] ?? json(2)',
  several:
    "const res = json(1); res.headers.append('set-cookie', 'a=1'); res.headers.append('set-cookie', 'b=2'); return res",
}
const JAVASCRIPT = ['/alias', '/given', '/handed', '/mapped', '/several']
const used = (from: string, names: string, does: string): string => {
  const all = names
    .split(', ')
    .filter((name) => new RegExp(`(?<![\\w.])${name}\\(|\\b${name}\\.`).test(does))
  return all.length ? `import { ${all.join(', ')} } from '${from}'\n` : ''
}
const endpoint = (does: string): string => `import type { EndpointHandler } from 'fyrqo/server'
${used('fyrqo/server', 'json', does)}${used('../../lib/answers.ts', 'reply, secured, slow, themed, withCors', does)}
export const GET: EndpointHandler = async (ctx) => {
  const q = ctx.url.searchParams.get('q') ?? ''
  ${does}
}
`
const FILES = {
  'src/lib/answers.ts': LIB,
  ...Object.fromEntries(
    Object.entries(GET).map(([name, does]) => [`src/routes/${name}/+server.ts`, endpoint(does)]),
  ),
}

describe.skipIf(!hasDuoryn)('answers whose headers change, in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-answers', FILES)
    both = await app.serve('answers', '', {})
  }, 600_000)
  afterAll(() => app?.end())

  test('only an answer that something else has too stays JavaScript', () => {
    const told = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
    expect(told.match(/^ {2}\/.*$/gm)?.map((line) => line.split(':')[0]?.trim())).toEqual(
      JAVASCRIPT,
    )
  })
  const paths = Object.keys(GET).flatMap((name) => [`/${name}`, `/${name}?q=ab`])
  for (const path of [
    ...paths,
    '/bad?q=%C3%A9',
    '/bad?q=%E2%82%AC',
    '/bad?q=a%0Ab',
    '/tagged?q=+x+',
  ])
    for (const [as, init] of Object.entries({
      plain: {},
      visitor: { headers: { cookie: 'theme=dark', origin: 'https://a.example' } },
    }))
      test(`${path} (${as})`, async () => {
        const headers = {
          'accept-encoding': 'identity',
          ...('headers' in init ? init.headers : {}),
        }
        // Bun writes a charset behind the type of `Response.json()`, and no other host does.
        const all = await Promise.all(
          [both.duo, both.alone].map((url) => got(url, path, { headers })),
        )
        const [duo, alone] = all.map((one) =>
          JSON.stringify(one).replace(/(json);charset=utf-8/, '$1'),
        )
        expect(duo).toEqual(alone)
      })
})
