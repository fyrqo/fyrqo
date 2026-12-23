/** From the outside in: the app's hooks, then each folder's guard and its hooks, then those of the page or endpoint. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import type { Before, Guard, LayoutModule, RouteDef } from '../../src/router/index.ts'
import { createHandler } from '../../src/server/handler.ts'
import { error, json } from '../../src/server/index.ts'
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
    return (await ask()).status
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
