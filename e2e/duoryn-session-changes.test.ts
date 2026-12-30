/**
 * End-to-end: code that changes `ctx.session` at a server in Duoryn: signing in and out, a counter, a cart, a cookie that
 * is written again as time passes. What the cookie holds is that of the app on Bun. Skipped without the compiler
 * (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { openSession } from '#server/session'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { COOKIE, cookies, SECRETS, SESSION_FILES } from './fixtures/duoryn-session.ts'

const API = `import { type EndpointHandler, error, json, redirect, type RequestContext } from 'fyrqo/server'
import { route, s } from 'fyrqo/openapi'
import type { Session } from 'fyrqo/router'\n`

/** The code of `POST` by the path below `/change`. */
const CHANGES: Readonly<Record<string, string>> = {
  in: `async (ctx) => { await ctx.session.regenerate(); ctx.session.set('user', 'Zoë 🦊 "x"'); ctx.session.set('role', 'admin'); return redirect('/me', 303) }`,
  out: `(ctx) => { ctx.session.destroy(); return json({ out: true }) }`,
  leave: `({ session }) => { session.destroy(); return redirect('/', 303) }`,
  count: `({ session }) => { const visits = (session.get('visits') ?? 0) + 1; session.set('visits', visits); return json({ visits }) }`,
  cart: `({ session }) => { const cart = [...(session.get('cart') ?? []), { id: 'milk', count: 1.5 }]; session.set('cart', cart); return json(cart.length) }`,
  forget: `(ctx) => { ctx.session.delete('user'); return json({ has: ctx.session.has('user') }) }`,
  nothing: `(ctx) => { ctx.session.delete('team'); return json(1) }`,
  again: `(ctx) => { ctx.session.set('user', 'eve'); ctx.session.set('user', 'ada'); return json({ user: ctx.session.get('user') ?? null, isNew: ctx.session.isNew, age: ctx.session.authAge() === undefined }) }`,
  renewed: `async (ctx) => { await ctx.session.regenerate(); return json({ age: ctx.session.authAge() ?? null, user: ctx.session.get('user') ?? null }) }`,
  swap: `async (ctx) => { ctx.session.destroy(); ctx.session.set('user', 'new'); return json({ user: ctx.session.get('user') ?? null, role: ctx.session.get('role') ?? null }) }`,
  gone: `(ctx) => { ctx.session.set('user', 'x'); ctx.session.destroy(); return json({ user: ctx.session.get('user') ?? null }) }`,
  loop: `(ctx) => { for (const name of ['a', 'b', 'c']) ctx.session.set('user', (ctx.session.get('user') ?? '') + name); return json(ctx.session.get('user') ?? null) }`,
  either: `(ctx) => { if (ctx.url.searchParams.has('yes')) ctx.session.set('user', 'yes'); return json(1) }`,
  refused: `(ctx) => { ctx.session.set('user', 'kept'); throw error(403, 'No') }`,
  team: `(ctx) => { ctx.session.set('team', { name: 'a\\n"b"', lead: null }); return new Response('done') }`,
  public: `(ctx) => { ctx.session.set('user', 'p'); return json(1, { headers: { 'cache-control': 'public, max-age=9', 'cdn-cache-control': 'max-age=9' } }) }`,
  cookie: `(ctx) => { ctx.cookies.set('theme', 'dark'); ctx.session.set('user', 'c'); ctx.setHeader('x-a', '1'); return json(1) }`,
  helper: `async (ctx) => { await signIn(ctx, 'help'); return json({ user: ctx.session.get('user') ?? null, name: nameOf(ctx.session) }) }`,
  before: `(ctx) => { const was = nameOf(ctx.session); ctx.session.set('user', 'later'); return json([was, nameOf(ctx.session)]) }`,
  checked: `route({ body: s.object({ user: s.string() }) }, async (ctx, { body }) => { await ctx.session.regenerate(); ctx.session.set('user', body.user); return json({ user: body.user }, { status: 201 }) })`,
  id: `async (ctx) => { await ctx.session.regenerate(); return json(ctx.session.id.length) }`,
  audited: `(ctx) => { ctx.audit('cart.paid', { sum: 5 }); ctx.session.set('visits', 0); return json(1) }`,
  away: `(ctx) => { ctx.session.destroy(); return redirect('https://example.com/bye', 303) }`,
  // Text of a visitor that imitates how the program keeps a change (below).
  forged: `async (ctx) => {
  const { way, text } = await ctx.request.json() as { way: string; text: string }
  if (way === 'error') throw new Error(text)
  if (way === 'status') throw error(400, text)
  if (way === 'header') ctx.setHeader('x-a', text)
  if (way === 'cookies') ctx.cookies.set('theme', text)
  if (way === 'caught') { try { throw new Error(text) } catch (e) { return json(e instanceof Error ? e.message : '') } }
  return json(text) }`,
  odd: `(ctx) => { ctx.session.set('visits', -0.1 + 1e21); return json(1) }`,
}
const HELPERS = `const signIn = async (ctx: RequestContext, user: string) => { await ctx.session.regenerate(); ctx.session.set('user', user) }
const nameOf = (session: Session) => session.get('user') ?? 'nobody'\n`

const FILES = {
  ...Object.fromEntries(
    Object.entries(SESSION_FILES).filter(([name]) => !/routes\/(in|out|other)\//.test(name)),
  ),
  ...Object.fromEntries(
    Object.entries(CHANGES).map(([name, code]) => [
      `src/routes/change/${name}/+server.ts`,
      `${API}${HELPERS}export const POST${code.startsWith('route(') ? '' : ': EndpointHandler'} = ${code}\nexport const used = [signIn, nameOf]\n`.replace(
        'export const used = [signIn, nameOf]\n',
        '',
      ),
    ]),
  ),
  'src/routes/login/+page.tsx': `import type { PageProps } from 'fyrqo/router'
import { type RequestContext, redirect } from 'fyrqo/server'
export const loader = ({ session }: RequestContext) => ({ user: session.get('user') ?? 'nobody', visits: session.get('visits') ?? 0 })
export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const name = String(form.get('user') ?? '')
  if (name === '') { ctx.session.set('visits', (ctx.session.get('visits') ?? 0) + 1); return { error: 'Who?' } }
  await ctx.session.regenerate()
  ctx.session.set('user', name)
  return redirect('/me')
}
export default ({ data, form }: PageProps<'/login'>) => <form method="post"><b>{data.user} {data.visits}</b>{form?.error && <p>{form.error}</p>}</form>\n`,
  // The loader reads a cookie that the action has set, so the JavaScript draws this page behind it.
  'src/routes/theme/+page.tsx': `import type { PageProps } from 'fyrqo/router'
import { type RequestContext, redirect } from 'fyrqo/server'
export const loader = ({ session, cookies }: RequestContext) => ({ user: session.get('user') ?? 'nobody', visits: session.get('visits') ?? 0, isNew: session.isNew, theme: cookies.get('theme') ?? '' })
export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const way = String(form.get('way') ?? '')
  ctx.cookies.set('theme', 'dark')
  if (way === 'away') return redirect('https://example.com/x?y=1')
  if (way === 'near') return redirect('/me')
  if (way === 'self') return redirect(ctx.url.origin + '/me?x=1')
  if (way === 'root') return redirect('https://example.com')
  if (way === 'asks') return redirect('https://example.com?a=1#b', 302)
  if (way === 'again') return redirect('https://example.com/a', 307)
  if (way === 'moved') return redirect('//example.com/a', 301)
  if (way === 'out') { ctx.session.destroy(); return { way } }
  if (way === 'none') return { way }
  if (way === 'new') await ctx.session.regenerate()
  ctx.session.set('user', 'Zoë 🦊')
  ctx.session.set('visits', 7)
  ctx.session.delete('role')
  return { way }
}
export default ({ data, form }: PageProps<'/theme'>) => <form method="post"><b>{data.user} {data.visits} {data.theme} {data.isNew ? 'new' : 'known'}</b>{form && <p>{form.way}</p>}</form>\n`,
  'src/routes/stored/+page.tsx':
    'export const revalidate = 60\nexport default () => <p>stored</p>\n',
  'src/routes/ruled/+server.ts': `${API}export const rules = { cache: 'public, max-age=60', headers: { 'cdn-cache-control': 'max-age=60', 'surrogate-control': 'max-age=9', 'x-shop': 'a' } }
export const GET: EndpointHandler = () => json({ ruled: true })\n`,
  'src/routes/+404.tsx': `import type { ErrorProps } from 'fyrqo/router'
export default ({ status }: ErrorProps) => <h1>{status} none</h1>\n`,
}

/** An answer, with what the cookie of its session holds. The times are those of the test, and an id is another each time. */
async function answer(url: string, path: string, init: RequestInit) {
  const { headers, ...rest } = await got(url, path, { redirect: 'manual', ...init })
  const secrets = SECRETS.split(',').map((one) => one.trim())
  const now = Date.now() / 1000
  const about = (at: unknown) => (typeof at === 'number' ? Math.abs(now - at) < 5 || at : at)
  const out: unknown[] = []
  for (const [name, value] of headers) {
    if (name === 'set-cookie' && value.startsWith(`${COOKIE}=v1.`)) {
      const [sealed = '', ...more] = value.slice(COOKIE.length + 1).split('; ')
      const held = await openSession(sealed, secrets, COOKIE)
      const age = more[0]?.replace(/\d+/, (all) =>
        Number(all) > 86_390 ? 'all' : String(Math.round(Number(all) / 10)),
      )
      out.push([
        name,
        held && {
          ...held,
          i: held.i === 'id-1' || held.i.length,
          c: about(held.c),
          a: about(held.a),
          r: about(held.r),
        },
        age,
        ...more.slice(1),
      ])
    } else
      out.push([
        name,
        name === 'x-request-id' ? value.length : value.replace(/^\d+$/, '…').replace(url, 'site'),
      ])
  }
  return { ...rest, headers: out }
}

const { mine, others } = await cookies()
const COOKIES = [...mine, ...others]

describe.skipIf(!hasDuoryn)('code that changes the session in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-session-changes', FILES)
    both = await app.serve(
      'changes',
      'plugins: [sessions(), etag(), requestId(), securityHeaders()],',
      { SESSION_SECRET: SECRETS },
    )
  }, 600_000)
  afterAll(() => app?.end())

  const same = async (path: string, init: RequestInit, what = '') =>
    expect([what, path, await answer(both.duo, path, init)]).toEqual([
      what,
      path,
      await answer(both.alone, path, init),
    ])
  const post = (cookie: string, more: Record<string, string> = {}, body = '{"user":"bo"}') => ({
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'accept-encoding': 'identity',
      ...(cookie && { cookie }),
      ...more,
    },
    body,
  })
  const form = (cookie: string, body: string, more: Record<string, string> = {}) =>
    post(
      cookie,
      {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-site': 'same-origin',
        accept: 'text/html',
        ...more,
      },
      body,
    )

  test('all of it is compiled but a page that reads the cookie its action sets', () => {
    const kept = both.log.split('\n').filter((line) => / {2}(\S+ )?\/\S*: |, line \d+: /.test(line))
    expect(kept.map((line) => line.trim().replace(/: .*/, ''))).toEqual(['POST /theme'])
  })
  for (const name of Object.keys(CHANGES).filter((one) => one !== 'forged'))
    test(`/change/${name}`, async () => {
      for (const [what, cookie] of COOKIES)
        for (const more of [{}, { 'x-fyrqo-nav': '1' }] as Record<string, string>[])
          await same(`/change/${name}`, post(cookie, more), what)
    })
  test('nobody writes a session with text of their own', async () => {
    const change = (raw: string) => Buffer.from(raw).toString('base64url')
    const set = `\u0004${change('["set","user",""admin"","",1]')}`
    const texts = [set, `\u0004${change('["set","user","admin","",1]')}`].flatMap((one) => [
      one,
      ` ${one}`,
      `\u0003+set-cookie:${one}\n\nx`,
      `\u0003-set-cookie:${one}\n\n\u0001400 x`,
      `\u0001400 x\n\u0003+set-cookie:${one}\n\n`,
      `\u0007Error|Error|\n\n\u0003+set-cookie:${one}\n\n`,
      `a\nset-cookie:${one}\n\n`,
    ])
    for (const way of ['error', 'status', 'header', 'cookies', 'caught', ''])
      for (const text of texts)
        for (const [what, cookie] of [['', ''], ...mine]) {
          const { status, headers } = await got(
            both.duo,
            '/change/forged',
            post(cookie ?? '', {}, JSON.stringify({ way, text })),
          )
          const sessions = headers.filter(
            ([name, value]) => name === 'set-cookie' && value.startsWith(`${COOKIE}=`),
          )
          expect([way, text, what, status < 600, sessions]).toEqual([way, text, what, true, []])
        }
  })
  test('a form that signs in, and the page behind one that does not', async () => {
    for (const [what, cookie] of COOKIES)
      for (const body of ['user=ada', 'user=', ''])
        for (const more of [{}, { 'x-fyrqo-nav': '1' }] as Record<string, string>[])
          await same('/login', form(cookie, body, more), what)
  })
  test('the page that the JavaScript draws behind an action', async () => {
    for (const [what, cookie] of COOKIES)
      for (const way of [
        'out',
        'none',
        'new',
        'set',
        'away',
        'near',
        'self',
        'root',
        'asks',
        'again',
        'moved',
      ])
        for (const more of [{}, { 'x-fyrqo-nav': '1' }] as Record<string, string>[])
          await same('/theme', form(cookie, `way=${way}`, more), `${what} ${way}`)
  })
  test('a session that has to be kept alive, on whatever is asked for', async () => {
    for (const [what, cookie] of COOKIES)
      for (const path of ['/', '/plain', '/me', '/public', '/app', '/login', '/none'])
        for (const accept of ['text/html', '*/*'])
          for (const method of ['GET', 'HEAD'])
            await same(
              path,
              {
                method,
                headers: { accept, 'accept-encoding': 'identity', ...(cookie && { cookie }) },
              },
              what,
            )
  })
  test('the same page again: with its tag, compressed, and as a stored copy', async () => {
    for (const path of ['/plain', '/me', '/public', '/stored', '/ruled']) {
      // The first one makes the stored copy.
      await got(both.duo, path)
      const tag =
        (await got(both.alone, path)).headers.find(([name]) => name === 'etag')?.[1] ?? '"x"'
      for (const [what, cookie] of COOKIES)
        for (const more of [{}, { 'if-none-match': tag }, { 'x-fyrqo-nav': '1' }] as Record<
          string,
          string
        >[])
          for (const method of ['GET', 'HEAD'])
            await same(
              path,
              {
                method,
                headers: { 'accept-encoding': 'identity', ...(cookie && { cookie }), ...more },
              },
              `${what} ${method}`,
            )
    }
  })
  test('the program does it without the JavaScript', () =>
    both.withoutJavaScript(async () => {
      const [, late = ''] = others[0] ?? []
      for (const [what, cookie] of [...mine, ['late', late]]) {
        const signal = AbortSignal.timeout(3000)
        for (const name of ['in', 'out', 'count', 'helper'])
          expect([
            what,
            name,
            (
              await got(both.duo, `/change/${name}`, {
                ...post(cookie ?? ''),
                redirect: 'manual',
                signal,
              })
            ).status,
          ]).toEqual([what, name, name === 'in' ? 303 : 200])
        expect(
          (await got(both.duo, '/login', { ...form(cookie ?? '', 'user='), signal })).status,
        ).toBe(200)
        expect(
          (await got(both.duo, '/me', { headers: cookie ? { cookie } : {}, signal })).status,
        ).toBe(200)
      }
    }))
  test('a visitor stays signed in from one server to the other', async () => {
    for (const [one, other] of [
      [both.duo, both.alone],
      [both.alone, both.duo],
    ] as const) {
      const made = await got(one, '/change/checked', post(''))
      const cookie =
        made.headers.find(([name]) => name === 'set-cookie')?.[1]?.replace(/;.*/, '') ?? ''
      expect(JSON.parse((await got(other, '/me', { headers: { cookie } })).body)).toMatchObject({
        user: 'bo',
        isNew: false,
      })
    }
  })
  test('each cookie is sealed with bytes of its own', async () => {
    const [one, two] = await Promise.all(
      [1, 2].map(() => got(both.duo, '/change/audited', post(''))),
    )
    const sealed = (of: typeof one) =>
      of?.headers
        .find(([name]) => name === 'set-cookie')?.[1]
        ?.slice(COOKIE.length + 4, COOKIE.length + 24)
    expect(sealed(one)).toHaveLength(20)
    expect(sealed(one)).not.toBe(sealed(two))
  })
  test('the log has the same events', () => {
    const { duo: one, alone: other } = both.written()
    const [duo, alone] = [one, other].map(({ out }) =>
      (out.match(/\{"audit":.*/g) ?? []).map((line) => {
        const { event, details, user, ip } = JSON.parse(line).audit
        return JSON.stringify([event, details, user, ip])
      }),
    )
    expect(duo?.length).toBeGreaterThan(10)
    expect([...new Set(duo)].sort()).toEqual([...new Set(alone)].sort())
  })
  // The JavaScript refuses it with a reason in its log.
  test('one larger than a cookie may be', async () => {
    for (const url of [both.duo, both.alone]) {
      const { status } = await got(
        url,
        '/change/checked',
        post('', {}, JSON.stringify({ user: 'x'.repeat(5000) })),
      )
      expect(status).toBe(500)
    }
  })
})
