/** From the outside in: the app's hooks, then each folder's guard and its hooks, then those of the page or endpoint. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import type { Before, Guard, LayoutModule, RouteDef } from '../../src/router/index.ts'
import { createHandler } from '../../src/server/handler.ts'
import { error, json, redirect } from '../../src/server/index.ts'
import { definePlugin, pluginHost, serverLifecycle } from '../../src/server/plugins.ts'

const seen: string[] = []
/** The fields of `ctx.locals`: each hook adds one with its name. */
const has = (locals: object): string => Object.keys(locals).join('+') || 'nothing'
const guard =
  (name: string): Guard =>
  (ctx) => {
    seen.push(`guard of ${name} sees ${has(ctx.locals)}`)
    return ctx.url.searchParams.get('refused') !== name
  }
const before = (name: string): Before[] => [
  (ctx) => {
    seen.push(`hook of ${name} sees ${has(ctx.locals)}`)
    return { locals: { [name]: true } }
  },
]
const layout = (name: string): LayoutModule => ({
  default: (props) => props.children,
  guard: guard(name),
  before: before(name),
})
const html = (text: string) => ({ __html: text }) as never

const routes: RouteDef[] = [
  {
    id: '/club/[id]',
    pattern: '/club/[id]',
    layouts: [layout('root'), layout('club')],
    page: {
      guard: guard('page'),
      before: before('page'),
      loader: (ctx) => void seen.push(`loader sees ${has(ctx.locals)}`),
      action: (ctx) => void seen.push(`action sees ${has(ctx.locals)}`),
      default: () => html('the page'),
    },
  },
  {
    id: '/club/cached',
    pattern: '/club/cached',
    layouts: [layout('root'), layout('club')],
    page: { revalidate: 60, guard: guard('page'), default: () => html('cached') },
  },
  {
    id: '/club/api',
    pattern: '/club/api',
    layouts: [layout('root'), layout('club')],
    endpoint: {
      guard: guard('endpoint'),
      before: before('endpoint'),
      GET: (ctx) => {
        seen.push(`handler sees ${has(ctx.locals)}`)
        return json('ok')
      },
    },
  },
]
const make = (dev = false) =>
  createHandler({
    manifest: { islands: {}, loader: '' },
    lifecycle: serverLifecycle,
    routes,
    hooks: { before: before('app') },
    plugins: pluginHost(
      [definePlugin({ name: 'tenant', before: () => void seen.push('plugin') })],
      routes,
    ),
    options: { dev, csrf: false },
  })

/** What ran for a request, in order. */
async function trace(path: string, init: RequestInit = {}, handler = make()) {
  seen.length = 0
  const res = await handler(new Request(`http://localhost${path}`, init))
  return { status: res.status, ran: [...seen] }
}
const page = { headers: { accept: 'text/html' } }

const way = [
  'plugin',
  'hook of app sees nothing',
  'guard of root sees app',
  'hook of root sees app',
  'guard of club sees app+root',
  'hook of club sees app+root',
]
const leaf = (name: string) => [
  `guard of ${name} sees app+root+club`,
  `hook of ${name} sees app+root+club`,
]

describe('what a request is asked, in order', () => {
  test('at a page, a form post and an endpoint', async () => {
    const all = (name: string, end: string) => [
      ...way,
      ...leaf(name),
      `${end} sees app+root+club+${name}`,
    ]
    expect(await trace('/club/7', page)).toEqual({ status: 200, ran: all('page', 'loader') })
    const post = { method: 'POST', body: new URLSearchParams({ a: '1' }), ...page }
    expect((await trace('/club/7', post)).ran.slice(0, 9)).toEqual(all('page', 'action'))
    expect(await trace('/club/api')).toEqual({ status: 200, ran: all('endpoint', 'handler') })
  })

  test('at a page from the cache, for every request', async () => {
    const handler = make()
    const ran = [...way, 'guard of page sees app+root+club']
    expect(await trace('/club/cached', page, handler)).toEqual({ status: 200, ran })
    expect(await trace('/club/cached', page, handler)).toEqual({ status: 200, ran })
  })

  test('a guard that refuses ends it: nothing further in runs', async () => {
    const refused = async (name: string) => (await trace(`/club/7?refused=${name}`, page)).ran
    expect(await refused('root')).toEqual(way.slice(0, 3))
    expect(await refused('club')).toEqual(way.slice(0, 5))
    expect(await refused('page')).toEqual([...way, ...leaf('page').slice(0, 1)])
  })
})

describe('a guard and the visitor a hook of the app found', () => {
  const visit = (check: Guard, dev = false) => {
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      lifecycle: serverLifecycle,
      routes: [
        {
          id: '/members',
          pattern: '/members',
          layouts: [{ default: (props) => props.children, guard: check }],
          endpoint: { GET: () => json('members only') },
        },
      ],
      hooks: {
        before: [(ctx) => ({ locals: { user: ctx.request.headers.get('x-user') ?? undefined } })],
      },
      options: { dev },
    })
    return async (user?: string) => {
      const init = user ? { headers: { 'x-user': user } } : {}
      return (await handler(new Request('http://localhost/members', init))).status
    }
  }

  test('one that refuses somebody refuses them, one that lets somebody in lets them in', async () => {
    const as = visit((ctx) => {
      if (ctx.locals.user === undefined) throw error(401)
      if (ctx.locals.user === 'mallory') throw error(403)
    })
    expect([await as('ada'), await as('mallory'), await as()]).toEqual([200, 403, 401])
  })
})

test('a refusal goes out with what the hooks around the guard set, whichever way it refuses', async () => {
  const refuse: Guard = (ctx) => {
    const way = ctx.request.headers.get('x-way')
    if (way === 'error') throw error(401, 'Sign in')
    if (way === 'redirect') throw redirect('/login')
    return way === 'returned' ? redirect('/login') : way !== 'false'
  }
  const layouts: LayoutModule[] = [{ default: (props) => props.children, guard: refuse }]
  const page = { default: () => html('the page') }
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    lifecycle: serverLifecycle,
    routes: [
      { id: '/page', pattern: '/page', layouts, page },
      { id: '/api', pattern: '/api', layouts, endpoint: { GET: () => json(true) } },
      { id: '/both', pattern: '/both', layouts, page, endpoint: { GET: () => json(true) } },
      { id: '/post', pattern: '/post', layouts, page, endpoint: { POST: () => json(true) } },
    ],
    hooks: {
      before: [
        (ctx) => {
          ctx.setHeader('x-from', 'the hook')
          ctx.cookies.set('seen', '1')
        },
      ],
    },
  })
  const answers = async (path: string) => {
    const all: string[] = []
    for (const way of ['false', 'error', 'redirect', 'returned', 'pass']) {
      const headers = { accept: 'application/json', 'x-way': way }
      const r = await handler(new Request(`http://localhost${path}`, { headers }))
      expect(r.headers.get('x-from')).toBe('the hook')
      expect(r.headers.get('set-cookie')).toStartWith('seen=1;')
      all.push(`${r.status} ${r.headers.get('location') ?? '-'} ${r.headers.get('vary') ?? '-'}`)
    }
    return all
  }
  // A browser gets the error page in place of the JSON of a refusal, so that varies by `Accept` everywhere.
  const alone = ['403 - Accept', '401 - Accept', '303 /login -', '303 /login -', '200 - -']
  expect(await answers('/page')).toEqual(alone)
  expect(await answers('/api')).toEqual(alone)
  // Beside an endpoint without `GET`, the page is the one answer.
  expect(await answers('/post')).toEqual(alone)
  // A page and an endpoint at one address: what a guard answers varies by `Accept`, as every other answer there.
  const shared = ['403 - Accept', '401 - Accept', '303 /login Accept', '303 /login Accept']
  expect(await answers('/both')).toEqual([...shared, '200 - Accept'])
})

describe('in development, a check that reads what a later hook adds', () => {
  const warned: string[] = []
  let spy: ReturnType<typeof spyOn>
  beforeAll(() => {
    spy = spyOn(console, 'warn').mockImplementation((text) => void warned.push(String(text)))
  })
  afterAll(() => spy.mockRestore())

  const auth: Before = () => ({ locals: { user: { banned: true } } })
  const notBanned: Before = (ctx) => {
    if (Object(ctx.locals.user).banned) throw error(403)
  }
  /** What the endpoint found on `ctx.locals`. */
  let fields: unknown
  const visit = async (dev: boolean, own: Partial<LayoutModule>, appHooks: Before[] = []) => {
    warned.length = 0
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      lifecycle: serverLifecycle,
      routes: [
        {
          id: '/club',
          pattern: '/club',
          layouts: [{ default: (props) => props.children, ...own }],
          endpoint: { GET: (ctx) => json(Object.keys(ctx.locals)) },
        },
      ],
      hooks: { before: appHooks },
      options: { dev },
    })
    const ask = () => handler(new Request('http://localhost/club'))
    await ask()
    const res = await ask()
    if (res.ok) fields = await res.json()
    return res.status
  }

  test('is told once, with who read and who adds', async () => {
    const own = { guard: notBanned as Guard, before: [auth] }
    expect(await visit(true, own)).toBe(200)
    expect(warned).toEqual([
      expect.stringContaining('/club: a `guard` read `ctx.locals.user`, and the hook `auth`'),
    ])
    expect(await visit(true, { before: [notBanned, auth] })).toBe(200)
    expect(warned).toEqual([
      expect.stringContaining('/club: the hook `notBanned` read `ctx.locals.user`, and the hook'),
    ])
  })

  test('a hook that puts another object in the place of ctx.locals keeps it, as in production', async () => {
    const replaces: Before = (ctx) => {
      ctx.locals = { ...ctx.locals, user: { banned: true } }
    }
    for (const dev of [true, false]) {
      expect(await visit(dev, { guard: notBanned as Guard }, [replaces])).toBe(403)
      expect(await visit(dev, { before: [replaces] })).toBe(200)
      expect(fields).toEqual(['user'])
    }
    expect(warned).toEqual([])
  })

  test('is not told when it is right, for a field nobody adds, or in production', async () => {
    expect(await visit(true, { guard: notBanned as Guard }, [auth])).toBe(403)
    expect(await visit(true, { guard: notBanned as Guard })).toBe(200)
    const lazy: Before = (ctx) => (ctx.locals.user ? undefined : { locals: { user: {} } })
    expect(await visit(true, { before: [lazy] })).toBe(200)
    expect(warned).toEqual([])
    expect(await visit(false, { guard: notBanned as Guard, before: [auth] })).toBe(200)
    expect(warned).toEqual([])
  })
})
