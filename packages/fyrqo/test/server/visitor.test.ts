/** Who may keep an answer: one made from a visitor's session or cookies is `private`. `crates/fyrqo/tests/visitor.rs`. */
import { expect, test } from 'bun:test'
import { Await, Suspense } from '#core'
import type { PageModule, RequestContext } from '#router'
import { createHandler, type Hooks, json, redirect } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'
import { sealSession } from '../../src/server/session.ts'

const KEY = 'k'.repeat(32)
const html = (s: string) => new SSRNode(s) as never
const page = (loader?: PageModule['loader'], more: Partial<PageModule> = {}): PageModule => ({
  default: () => html('<h1>Page</h1>'),
  ...(loader ? { loader } : {}),
  ...more,
})
const user = (ctx: RequestContext) => ({ user: ctx.session.get('user') ?? null })
/** Reads the headers itself, as a library for sign-ins does: the server sees no session and no cookie read. */
const guard = (ctx: RequestContext) => ctx.request.headers.get('x-user') === 'ada'
const pages: Record<string, PageModule> = {
  '/plain': page(),
  '/guarded': page(undefined, { guard }),
  '/guarded/open': page(undefined, { guard, cache: 'public, no-cache' }),
  '/account': page(user),
  '/theme': page((ctx) => ({ theme: ctx.cookies.get('theme') ?? null })),
  '/visits': page((ctx) => ctx.cookies.set('seen', '1')),
  '/titled': page(undefined, { head: ({ url }) => ({ title: url.hostname }) }),
  '/titled/theme': page(undefined, {
    head: ({ cookies }) => ({ title: cookies.get('theme') ?? 'none' }),
  }),
  '/titled/user': page(undefined, { head: (ctx) => ({ title: String(user(ctx).user) }) }),
  '/open': page(user, { cache: 'public, max-age=60' }),
  '/ruled': page(user),
  '/moved': page((ctx) => {
    if (ctx.session.get('user')) throw redirect('/account')
  }),
  '/slow': page(undefined, {
    default: () =>
      Suspense({
        fallback: html('…'),
        get children() {
          return Await({
            value: new Promise((done) => setTimeout(done, 5)),
            children: () => html('late'),
          })
        },
      }) as never,
  }),
}
/** `/hooked`: the hook reads the session, the page nothing. */
const handle: Hooks['handle'] = ({ ctx, resolve }) => {
  if (ctx.url.pathname === '/hooked') ctx.locals.user = ctx.session.get('user')
  return resolve(ctx)
}
const app = createHandler({
  manifest: { islands: {}, loader: '' },
  routes: [
    ...Object.entries({ ...pages, '/hooked': page() }).map(([path, page]) => ({
      ...{ id: path, pattern: path, layouts: [], page },
    })),
    {
      ...{ id: '/api/me', pattern: '/api/me', layouts: [] },
      endpoint: { GET: (ctx) => json(user(ctx)), POST: (ctx) => json(user(ctx)) },
    },
    {
      ...{ id: '/api/guarded', pattern: '/api/guarded', layouts: [] },
      endpoint: { guard, GET: () => json(1), POST: () => json(1) },
    },
    ...[{ guard }, { before: [() => {}] }].map((asks, i) => ({
      ...{ id: `/folder/${i}`, pattern: `/folder/${i}`, page: page() },
      layouts: [{ default: () => html('<h1>Page</h1>'), ...asks }],
    })),
  ],
  hooks: { handle },
  options: {
    session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_SESSION' },
    headers: [{ path: '/ruled', set: { 'cache-control': 'max-age=5' }, remove: [] }],
    trustedOrigins: [],
    dev: false,
  },
})

const now = Math.floor(Date.now() / 1000)
const sid = await sealSession({ i: 'id', d: { user: 'ada' }, c: now, a: now }, KEY, 'sid')
const said = async (
  path: string,
  cookie = '',
  method = 'GET',
  authorization = '',
): Promise<string | null> => {
  const accept = path.startsWith('/api') ? 'application/json' : 'text/html'
  const headers = {
    ...{ accept, origin: 'http://x', 'x-user': 'ada' },
    ...(cookie ? { cookie } : {}),
    ...(authorization ? { authorization } : {}),
  }
  const response = await app(new Request(`http://x${path}`, { method, headers }), {
    env: { FYRQO_TEST_SESSION: KEY },
  })
  await response.text()
  return response.headers.get('cache-control')
}

test('an answer made from the visitor’s session or cookies is private, any other as before', async () => {
  const rows: [path: string, nobody: string | null, signedIn: string | null][] = [
    ['/plain', 'no-cache', 'no-cache'],
    ['/account', 'no-cache', 'private, no-cache'],
    ['/hooked', 'no-cache', 'private, no-cache'],
    // Something of the page may still ask for the session when its headers are gone.
    ['/slow', 'no-cache', 'private, no-cache'],
    // What the app says itself: in the page, or in the config.
    ['/open', 'public, max-age=60', 'public, max-age=60'],
    ['/ruled', 'max-age=5', 'max-age=5'],
    ['/moved', 'no-cache', null],
    ['/api/me', null, 'private'],
  ]
  for (const [path, nobody, signedIn] of rows) {
    expect([path, await said(path), await said(path, `sid=${sid}`)]).toEqual([
      path,
      nobody,
      signedIn,
    ])
    expect([path, await said(path, `sid=${sid}`, 'HEAD')]).toEqual([path, signedIn])
  }
  // A cookie that no session is in is nobody's.
  expect(await said('/account', 'sid=v1.no')).toBe('no-cache')
  // An answer to a form is kept by nobody anyway.
  expect(await said('/api/me', `sid=${sid}`, 'POST')).toBe(null)
})

test('what a guard lets a visitor with cookies or credentials in to is private', async () => {
  const rows: [path: string, guest: string | null, visitor: string | null][] = [
    ['/guarded', 'no-cache', 'private, no-cache'],
    ['/folder/0', 'no-cache', 'private, no-cache'],
    // A hook may only count visits: there the app says it.
    ['/folder/1', 'no-cache', 'no-cache'],
    ['/guarded/open', 'public, no-cache', 'public, no-cache'],
    ['/api/guarded', null, 'private'],
  ]
  for (const [path, guest, visitor] of rows) {
    expect([path, await said(path)]).toEqual([path, guest])
    expect([path, await said(path, 'token=1')]).toEqual([path, visitor])
    expect([path, await said(path, '', 'GET', 'Basic YTpi')]).toEqual([path, visitor])
  }
  expect(await said('/api/guarded', 'token=1', 'POST')).toBe(null)
})

test('a cookie that is read or given makes it private too', async () => {
  expect(await said('/theme')).toBe('no-cache')
  expect(await said('/theme', 'other=1')).toBe('no-cache')
  expect(await said('/theme', 'theme=dark')).toBe('private, no-cache')
  expect(await said('/plain', 'theme=dark')).toBe('no-cache')
  expect(await said('/visits')).toBe('private, no-cache')
})

test('a `head` makes a page private by what it reads, not by being asked', async () => {
  const both = `theme=dark; sid=${sid}`
  expect(await said('/titled', both)).toBe('no-cache')
  expect(await said('/titled/theme', both)).toBe('private, no-cache')
  expect(await said('/titled/theme', 'other=1')).toBe('no-cache')
  expect(await said('/titled/user', both)).toBe('private, no-cache')
  expect(await said('/titled/user')).toBe('no-cache')
})
