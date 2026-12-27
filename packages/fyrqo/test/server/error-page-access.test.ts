/**
 * An error page shows no more than the guards and hooks around it allow: a layout is drawn, and its loader runs, only
 * for a request that this layout let through. The Rust runtime's are in `crates/fyrqo/tests/error_pages.rs`.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { NAV_HEADER } from '#config/defaults-navigation'
import { deserialize } from '#config/serial'
import { signal } from '#core'
import * as resolve from '#i18n/resolve'
import type {
  Boundary,
  ErrorModule,
  HookRequestContext,
  LayoutModule,
  PageModule,
  RequestContext,
  RouteDef,
} from '#router'
import type { I18nOptions } from '#spec'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { error, json, notFound, redirect } from '../../src/server/index.ts'
import { definePlugin, type Plugin, pluginHost } from '../../src/server/plugins.ts'
import { island, SSRNode } from '../../src/server/runtime.ts'
import { defineStore, useStore } from '../../src/store/index.ts'

/** What the admin layout loads. */
const SECRET = 'numbers-of-the-admins'
const TEAM = 'names-of-the-team'
const kept = defineStore('error-page-access', () => ({ secret: signal('none') }))

const html = (text: string) => new SSRNode(text) as never
const inner = (node: unknown): string =>
  Array.isArray(node) ? node.map(inner).join('') : node instanceof SSRNode ? node.t : ''

/** What the requests of a test ran, in order. */
let calls: string[] = []
let logged: ReturnType<typeof spyOn<Console, 'error'>>
beforeEach(() => {
  calls = []
  logged = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => logged.mockRestore())

/** `run`, noted in `calls` as `name`. */
const noted =
  <A extends unknown[], R>(name: string, run: (...args: A) => R) =>
  (...args: A): R => {
    calls.push(name)
    return run(...args)
  }
const isAdmin = (ctx: RequestContext): boolean => ctx.request.headers.get('x-user') === 'admin'
const ADMIN = { 'x-user': 'admin' }

/** A layout that draws what its loader gave, hands it to an island and keeps it in a store. */
const layout = (name: string, data: string, parts: Partial<LayoutModule> = {}): LayoutModule => {
  const view = island(
    'src/view.tsx',
    'View',
    () => new SSRNode(useStore(kept).secret.value),
  ) as (props: { data: unknown }) => unknown
  return {
    loader: noted(`${name} loader`, () => {
      if (data !== 'menu') useStore(kept).secret.value = data
      return data
    }),
    default: (p: { data?: unknown; children?: unknown }) =>
      html(`<${name}>${p.data}${inner(view({ data: p.data }))}${inner(p.children)}</${name}>`),
    ...parts,
  }
}
const errorPage = (label: string): ErrorModule => ({
  default: (p) => html(`<p>${label} ${p.status} ${p.message} ${JSON.stringify(p.params)}</p>`),
})

interface Parts {
  root?: Partial<LayoutModule>
  admin?: Partial<LayoutModule>
  team?: Partial<LayoutModule>
  /** The layout of a folder `[org]` beside `admin`, which is asked before it. */
  org?: Partial<LayoutModule>
  /** `/admin/users`. */
  page?: Partial<PageModule>
  hooks?: Hooks
  plugins?: Plugin[]
  /** The error pages of each folder: both, unless named. */
  errors?: Partial<Record<'root' | 'admin' | 'team' | 'org', readonly ('error' | 'notFound')[]>>
  /** The URL of the admin folder. */
  folder?: string
  i18n?: I18nOptions
}

/**
 * An app with a page and an endpoint in `admin`, a page in `admin/team`, and a layout, `+error` and `+404` in each
 * folder, put together as the build does: a route has the nearest error page at or above its folder.
 */
function site(parts: Parts) {
  const { folder = '/admin' } = parts
  const root = layout('root', 'menu', parts.root)
  const admin = layout('admin', SECRET, parts.admin)
  const team = layout('team', TEAM, parts.team)
  const errors = (name: 'root' | 'admin' | 'team' | 'org', layouts: LayoutModule[]) =>
    Object.fromEntries(
      (parts.errors?.[name] ?? ['error', 'notFound']).map((kind): [string, Boundary] => [
        kind,
        { page: errorPage(`${name}-${kind}`), layouts },
      ]),
    )
  const atRoot = errors('root', [root])
  const inAdmin = { ...atRoot, ...errors('admin', [root, admin]) }
  const inTeam = { ...inAdmin, ...errors('team', [root, admin, team]) }
  const inOrg = parts.org && errors('org', [root, layout('org', 'open', parts.org)])
  const at = (pattern: string) =>
    ({ id: pattern.slice(1) || '/', pattern }) as Pick<RouteDef, 'id' | 'pattern'>
  const page: PageModule = { default: () => html('<p>the page</p>') }
  const routes: RouteDef[] = [
    { ...at('/'), page, layouts: [root], ...atRoot },
    {
      ...at(`${folder}/users`),
      page: { ...page, ...parts.page },
      layouts: [root, admin],
      ...inAdmin,
    },
    { ...at(`${folder}/team/list`), page, layouts: [root, admin, team], ...inTeam },
    {
      ...at(`${folder}/export`),
      endpoint: { GET: () => json({ rows: SECRET }) },
      layouts: [],
      ruleLayouts: [root, admin],
      ...inAdmin,
    },
  ]
  return createHandler({
    manifest: { islands: { 'src/view.tsx': '/view.js' }, loader: '', router: '/router.js' },
    routes,
    fallbacks: [
      { ...at(`${folder}/team`), ...inTeam },
      ...(inOrg ? [{ ...at('/[org]'), ...inOrg }] : []),
      { ...at(folder), ...inAdmin },
      { ...at('/'), ...atRoot },
    ],
    hooks: { audit: () => {}, ...parts.hooks },
    plugins: pluginHost(parts.plugins, routes),
    i18n: resolve,
    options: {
      builtins: [],
      trustedOrigins: [],
      dev: false,
      navigation: 'client',
      ...(parts.i18n ? { i18n: parts.i18n } : {}),
    },
  })
}

interface Seen {
  status: number
  location: string | null
  cache: string | null
  body: string
}

/** Asks an app for a page as a browser does. */
async function ask(
  parts: Parts,
  path: string,
  headers: Record<string, string> = {},
  method = 'GET',
  platform?: unknown,
): Promise<Seen> {
  const request = new Request(`http://localhost${path}`, {
    method,
    headers: { accept: 'text/html', ...headers },
  })
  const response = await site(parts)(request, platform)
  return {
    status: response.status,
    location: response.headers.get('location'),
    cache: response.headers.get('cache-control'),
    body: await response.text(),
  }
}

/** The error page a request got (`admin-error 403`), and the layouts drawn around it. */
function shown({ status, body }: Seen): string {
  const page = /<p>(\S+) (\d+) /.exec(body)
  if (!page) return `${status} plain`
  expect(Number(page[2])).toBe(status)
  const around = ['root', 'admin', 'team'].filter((name) => body.includes(`<${name}>`))
  return [...around, `${page[1]} ${status}`].join(' > ')
}

/** Nothing of what the guarded layouts load is in the answer, and their loaders did not run. */
function expectNothingOf(seen: Seen): void {
  for (const secret of [SECRET, TEAM]) expect(seen.body).not.toContain(secret)
  expect(calls).not.toContain('admin loader')
  expect(calls).not.toContain('team loader')
}

/** Each way a guard refuses with an error page. */
const REFUSALS: Record<string, { refuse: () => unknown; status: number }> = {
  false: { refuse: () => false, status: 403 },
  'throw error(403)': {
    refuse: () => {
      throw error(403, 'Admins only')
    },
    status: 403,
  },
  'return error(401)': { refuse: () => error(401, 'Sign in'), status: 401 },
}

describe('a visitor who is refused', () => {
  for (const [name, { refuse, status }] of Object.entries(REFUSALS))
    test(`by a guard (${name}) gets the error page above the folder`, async () => {
      const admin = { guard: (ctx: RequestContext) => isAdmin(ctx) || refuse() }
      const seen = await ask({ admin }, '/admin/users')
      expect(shown(seen)).toBe(`root > root-error ${status}`)
      expect(seen.cache).toBe('no-store')
      expectNothingOf(seen)
      expect(calls).toEqual(['root loader'])
      const allowed = await ask({ admin }, '/admin/users', ADMIN)
      expect(allowed.status).toBe(200)
      expect(allowed.body).toContain(`<admin>${SECRET}`)
    })

  test('by a `before` hook of the layout, too', async () => {
    for (const refuse of [
      () => error(403, 'Admins only'),
      () => {
        throw error(403, 'Admins only')
      },
    ]) {
      const admin = { before: [(ctx: HookRequestContext) => (isAdmin(ctx) ? undefined : refuse())] }
      calls = []
      const seen = await ask({ admin }, '/admin/users')
      expect(shown(seen)).toBe('root > root-error 403')
      expectNothingOf(seen)
      expect((await ask({ admin }, '/admin/users', ADMIN)).status).toBe(200)
    }
  })

  test('with a redirect is sent there, and nothing renders', async () => {
    const away = () => redirect('/login')
    for (const admin of [{ guard: away }, { before: [away] }]) {
      const seen = await ask({ admin }, '/admin/users')
      expect([seen.status, seen.location, seen.body]).toEqual([303, '/login', ''])
      expect(calls).toEqual([])
    }
  })

  test('by an inner folder gets the page of the outer one that let them in', async () => {
    const parts = { admin: { guard: isAdmin }, team: { guard: () => false } }
    const inside = await ask(parts, '/admin/team/list', ADMIN)
    expect(shown(inside)).toBe('root > admin > admin-error 403')
    expect(inside.body).toContain(SECRET)
    expect(inside.body).not.toContain(TEAM)
    expect(calls).toEqual(['root loader', 'admin loader'])
    calls = []
    const outside = await ask(parts, '/admin/team/list')
    expect(shown(outside)).toBe('root > root-error 403')
    expectNothingOf(outside)
  })

  test('stays refused: the check is not asked again for the folder, which it might let them in to', async () => {
    const guard = noted('admin guard', (ctx: RequestContext) => ctx.route.id === '/admin')
    const seen = await ask({ admin: { guard } }, '/admin/users')
    expect(shown(seen)).toBe('root > root-error 403')
    expectNothingOf(seen)
    expect(calls).toEqual(['admin guard', 'root loader'])
  })

  test('gets the route’s own error page when only markup is around it, also in an app without folders', async () => {
    const page: PageModule = { default: () => html('<p>the page</p>'), guard: () => false }
    const layouts = [
      { default: (p) => html(`<main>${inner(p.children)}</main>`) },
    ] as LayoutModule[]
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        { id: '/x', pattern: '/x', page, layouts, error: { page: errorPage('own'), layouts } },
      ],
      hooks: { audit: () => {} },
    })
    const response = await handler(
      new Request('http://localhost/x', { headers: { accept: 'text/html' } }),
    )
    expect(await response.text()).toContain('<main><p>own 403 ')
  })

  test('gets the page at the root on its own when no layout lets them in, else a plain answer', async () => {
    const guard = () => false
    // The root layout is around every error page of the app.
    const root = await ask({ root: { guard }, admin: { guard } }, '/admin/users')
    expect(shown(root)).toBe('root-error 403')
    expect(calls).toEqual([])
    const none = await ask({ admin: { guard }, errors: { root: [] } }, '/admin/users')
    expect(shown(none)).toBe('403 plain')
    expectNothingOf(none)
  })

  test('leaves the loaders of the outer layouts the params of the folder the page is in', async () => {
    const seen: unknown[] = []
    const parts: Parts = {
      folder: '/orgs/[org]',
      hooks: { before: [(ctx) => void seen.push(['before', ctx.route.id, ctx.params])] },
      root: { loader: (ctx) => void seen.push(['loader', ctx.route.id, ctx.params]) },
      admin: { guard: () => false },
    }
    const refused = await ask(parts, '/orgs/acme/users')
    expect(shown(refused)).toBe('root > root-error 403')
    // A guard answered for the org: nothing that runs for the page at the root goes by it.
    expect(seen).toEqual([
      ['before', '/orgs/[org]/users', { org: 'acme' }],
      ['before', '/', {}],
      ['loader', '/orgs/[org]/users', {}],
    ])
    // The page itself is told the request's own, as ever.
    expect(refused.body).toContain('{"org":"acme"}</p>')
  })

  test('gets the same at an endpoint opened in a browser, and for a form post', async () => {
    const admin = { guard: isAdmin }
    const endpoint = await ask({ admin }, '/admin/export')
    expect(shown(endpoint)).toBe('root > root-error 403')
    expectNothingOf(endpoint)
    const action = noted('action', () => ({ done: true }))
    const post = await ask({ admin, page: { action } }, '/admin/users', {}, 'POST')
    expect(shown(post)).toBe('root > root-error 403')
    expectNothingOf(post)
    expect(calls).not.toContain('action')
    // A client that does not ask for HTML gets JSON, as ever.
    const data = await ask({ admin }, '/admin/users', { accept: 'application/json' })
    expect(JSON.parse(data.body)).toMatchObject({ status: 403, detail: 'Forbidden' })
  })

  test('leaves the `after` hooks the request as its hooks left it', async () => {
    const found: unknown[] = []
    const hooks: Hooks = {
      before: [() => ({ locals: { user: 'Ada' } })],
      after: [async ({ ctx }) => void found.push(ctx.locals.user, await ctx.request.text())],
    }
    const app = site({ hooks, admin: { guard: () => false }, page: { action: () => null } })
    const request = { method: 'POST', body: 'a draft', headers: { accept: 'text/html' } }
    expect((await app(new Request('http://localhost/admin/users', request))).status).toBe(403)
    expect(found).toEqual(['Ada', 'a draft'])
  })
})

describe('an address without a route', () => {
  const REDIRECT = { 'redirect()': { refuse: () => redirect('/login') } }
  for (const [name, { refuse }] of Object.entries({ ...REFUSALS, ...REDIRECT }))
    test(`below a guarded folder (${name}): the 404 of the next folder out, not the guard's answer`, async () => {
      const refusing = (ctx: RequestContext) => isAdmin(ctx) || refuse()
      const visitor = await ask({ admin: { guard: refusing } }, '/admin/xyz')
      expect(shown(visitor)).toBe('root > root-notFound 404')
      expect([visitor.location, visitor.cache]).toEqual([null, 'no-store'])
      expectNothingOf(visitor)
      const admin = await ask({ admin: { guard: refusing } }, '/admin/xyz', ADMIN)
      expect(shown(admin)).toBe('root > admin > admin-notFound 404')
      expect(admin.body).toContain(SECRET)
    })

  test('the headers and cookies a check sets are sent, whoever it lets in', async () => {
    const guard = (ctx: RequestContext) => {
      ctx.setHeader('x-asked', 'yes')
      ctx.cookies.set('seen', '1')
      return isAdmin(ctx)
    }
    const app = site({ admin: { guard } })
    for (const user of ['visitor', 'admin']) {
      const headers = { accept: 'text/html', 'x-user': user }
      const answer = await app(new Request('http://localhost/admin/xyz', { headers }))
      expect([answer.status, answer.headers.get('x-asked')]).toEqual([404, 'yes'])
      expect(answer.headers.get('set-cookie')).toStartWith('seen=1')
    }
  })

  test('the `before` hooks of the folder decide as well, and add their `locals`', async () => {
    const admin: Partial<LayoutModule> = {
      before: [
        (ctx) => (isAdmin(ctx) ? { locals: { user: 'Ada' } } : redirect('/login')),
        noted('second', () => undefined),
      ],
      loader: (ctx) => `for ${ctx.locals.user}`,
    }
    expect(shown(await ask({ admin }, '/admin/xyz'))).toBe('root > root-notFound 404')
    expect(calls).toEqual(['root loader'])
    const seen = await ask({ admin }, '/admin/xyz', ADMIN)
    expect(shown(seen)).toBe('root > admin > admin-notFound 404')
    expect(seen.body).toContain('<admin>for Ada')
  })

  test('a folder with `+error` only draws that, with the status 404', async () => {
    const parts: Parts = {
      admin: { guard: isAdmin },
      errors: { admin: ['error'], root: ['error'] },
    }
    expect(shown(await ask(parts, '/admin/xyz'))).toBe('root > root-error 404')
    expect(shown(await ask(parts, '/admin/xyz', ADMIN))).toBe('root > admin > admin-error 404')
  })

  test('asks what a page there would be asked, in its order, once for each folder', async () => {
    const parts: Parts = {
      hooks: { before: [noted('app before', () => undefined)] },
      root: { before: [noted('root before', () => undefined)] },
      admin: {
        guard: noted('admin guard', isAdmin),
        before: [noted('admin before', () => undefined)],
      },
      team: { guard: noted('team guard', () => false) },
    }
    const admin = await ask(parts, '/admin/team/xyz', ADMIN)
    expect(shown(admin)).toBe('root > admin > admin-notFound 404')
    // The team's page first, then the admins' own.
    const outer = ['app before', 'root before']
    const way = [...outer, 'admin guard', 'admin before']
    expect(calls).toEqual([...way, 'team guard', ...way, 'root loader', 'admin loader'])
    calls = []
    const visitor = await ask(parts, '/admin/team/xyz')
    expect(shown(visitor)).toBe('root > root-notFound 404')
    const refused = [...outer, 'admin guard']
    expect(calls).toEqual([...refused, ...refused, ...outer, 'root loader'])
  })

  test('a check that goes by the folder lets a visitor in to that folder alone', async () => {
    const mayEnter = (ctx: RequestContext): boolean =>
      isAdmin(ctx) || !/^\/admin(?!\/team)/.test(ctx.route.id ?? '')
    const guard = { guard: mayEnter }
    const before = {
      before: [(ctx: RequestContext) => (mayEnter(ctx) ? undefined : error(403))],
    }
    const no = { guard: () => false }
    const refuse = { before: [() => error(403)] }
    // The folder of `/admin/xyz` is asked after `[org]`, which the outer check lets everybody in to.
    const beside: Parts[] = [
      { root: guard, org: no },
      { root: guard, org: refuse },
      { root: before, org: refuse },
      { hooks: before, org: refuse },
    ]
    for (const parts of beside) {
      calls = []
      const visitor = await ask(parts, '/admin/xyz')
      expect(shown(visitor)).toBe('root > root-notFound 404')
      expectNothingOf(visitor)
      expect(shown(await ask(parts, '/admin/xyz', ADMIN))).toBe('root > admin > admin-notFound 404')
    }
    // `admin` is asked after the folder `team` in it, which the outer check lets everybody in to.
    const inside: Parts[] = [
      { root: guard, team: no },
      { root: before, team: refuse },
      { hooks: before, team: refuse },
    ]
    for (const parts of inside) {
      calls = []
      const missing = await ask(parts, '/admin/team/xyz')
      expect(shown(missing)).toBe('root > root-notFound 404')
      expectNothingOf(missing)
      const refused = await ask(parts, '/admin/team/list')
      expect(shown(refused)).toBe('root > root-error 403')
      expectNothingOf(refused)
    }
  })

  test('the checks get the folder as `ctx.route.id` and its params, the loaders and the page the params', async () => {
    const seen: unknown[] = []
    const parts: Parts = {
      folder: '/orgs/[org]',
      admin: {
        guard: (ctx) => seen.push([ctx.route.id, ctx.params]) > 0 && ctx.params.org === 'a b',
        before: [(ctx) => void seen.push(ctx.route.id)],
        loader: (ctx) => seen.push([ctx.route.id, ctx.params]),
      },
    }
    const own = await ask(parts, '/orgs/a%20b/xyz')
    expect(shown(own)).toBe('root > admin > admin-notFound 404')
    expect(own.body).toContain('{"org":"a b"}</p>')
    const params = { org: 'a b' }
    expect(seen).toEqual([['/orgs/[org]', params], '/orgs/[org]', [null, params]])
    expect(shown(await ask(parts, '/orgs/other/xyz'))).toBe('root > root-notFound 404')
    // An address the folder cannot read its params from is not in it.
    expect(shown(await ask(parts, '/orgs/%E0/xyz'))).toBe('root > root-notFound 404')
  })

  test('so is a page in a language it does not have', async () => {
    const locale = (code: string, og: string) => {
      const plural = { categories: ['other' as const], expr: '0' }
      return { code, name: code, dir: 'ltr' as const, og, plural }
    }
    const i18n: I18nOptions = {
      source: 'en',
      locales: [locale('en', 'en_US'), locale('es', 'es_ES')],
      routing: 'prefix-except-source',
      queryParam: 'lang',
      detect: ['url'],
      cookie: false,
      catalogs: { en: [], es: [] },
      pages: [{ path: '/admin/**', locales: ['en'] }],
    }
    const parts: Parts = { i18n, admin: { guard: noted('admin guard', isAdmin) } }
    expect((await ask(parts, '/admin/users', ADMIN)).status).toBe(200)
    const visitor = await ask(parts, '/es/admin/users')
    expect(shown(visitor)).toBe('root > root-notFound 404')
    calls = []
    const admin = await ask(parts, '/es/admin/users', ADMIN)
    expect(shown(admin)).toBe('root > admin > admin-notFound 404')
    expect(calls).toEqual(['admin guard', 'root loader', 'admin loader'])
  })

  test('with a guard on the root layout, the 404 has no layout around it', async () => {
    const guarded: Parts = { root: { guard: isAdmin } }
    expect(shown(await ask(guarded, '/xyz'))).toBe('root-notFound 404')
    expect(calls).toEqual([])
    expect(shown(await ask(guarded, '/xyz', ADMIN))).toBe('root > root-notFound 404')
  })
})

describe('a request that was let in', () => {
  const open = { guard: noted('guard', isAdmin), before: [noted('before', () => undefined)] }

  test('gets the error pages of the folder, and no check is asked twice', async () => {
    const parts: Parts = { hooks: { before: [noted('app before', () => undefined)] }, admin: open }
    const page = {
      loader: () => {
        throw notFound('No such user')
      },
    }
    const missing = await ask({ ...parts, page }, '/admin/users', ADMIN)
    expect(shown(missing)).toBe('root > admin > admin-notFound 404')
    expect(calls.filter((c) => !c.endsWith('loader'))).toEqual(['app before', 'guard', 'before'])
    const action = () => {
      throw error(409, 'Taken')
    }
    const post = await ask({ ...parts, page: { action } }, '/admin/users', ADMIN, 'POST')
    expect(shown(post)).toBe('root > admin > admin-error 409')
    const after = [
      () => {
        throw error(503, 'Busy')
      },
    ]
    const late = await ask({ ...parts, page: { after } }, '/admin/users', ADMIN)
    expect(shown(late)).toBe('root > admin > admin-error 503')
  })

  test('and refused by the page itself: its folder is asked before the error page', async () => {
    const seen = await ask({ admin: open, page: { guard: () => false } }, '/admin/users', ADMIN)
    expect(shown(seen)).toBe('root > admin > admin-error 403')
    expect(calls).toEqual(['guard', 'before', 'guard', 'before', 'root loader', 'admin loader'])
  })

  test('a check that fails lets nobody in', async () => {
    const broken = () => {
      throw new Error('the database is down')
    }
    const told: unknown[] = []
    const hooks: Hooks = { handleError: ({ where, status }) => told.push([where, status]) }
    for (const admin of [{ guard: broken }, { before: [broken] }]) {
      const page = await ask({ hooks, admin }, '/admin/users')
      expect(shown(page)).toBe('root > root-error 500')
      const missing = await ask({ hooks, admin }, '/admin/xyz')
      expect(shown(missing)).toBe('root > root-notFound 404')
      expectNothingOf(missing)
    }
    // Asked for the error page alone, its failure is the error page's: the answer is still the 404.
    expect(told).toEqual([
      ['request', 500],
      ['error-page', 404],
      ['request', 500],
      ['error-page', 404],
    ])
  })
})

describe('what comes before the layouts', () => {
  const refuse = () => error(403, 'Closed')
  const closed = (ctx: { url: URL }) => ctx.url.pathname.startsWith('/admin')
  const gate = definePlugin({ name: 'gate', before: (ctx) => (closed(ctx) ? refuse() : undefined) })
  const ways: Record<string, Parts> = {
    '`handle`': {
      hooks: { handle: ({ ctx, resolve }) => (closed(ctx) ? (refuse() as never) : resolve(ctx)) },
    },
    'a `before` hook of the app': {
      hooks: { before: [(ctx) => (closed(ctx) ? refuse() : undefined)] },
    },
    'a plugin': { plugins: [gate] },
  }
  for (const [name, parts] of Object.entries(ways))
    test(`${name} refuses: no layout that loads data, with or without a guard of its own`, async () => {
      for (const path of ['/admin/users', '/admin/xyz']) {
        const seen = await ask(parts, path)
        expect(shown(seen)).toMatch(/^root-(error 403|notFound 404)$/)
        expect(calls).toEqual([])
      }
      expect((await ask(parts, '/')).body).toContain('<root>menu')
    })

  test('layouts of markup alone: the nearest error page, and nothing is asked', async () => {
    const markup = { loader: undefined } as never
    for (const [name, way] of Object.entries(ways)) {
      const parts: Parts = { ...way, root: markup, admin: markup }
      const refused = await ask(parts, '/admin/users')
      expect([name, shown(refused)]).toEqual([name, 'root > admin > admin-error 403'])
    }
    const hooks: Hooks = { before: [noted('app before', () => undefined)] }
    const missing = await ask({ hooks, root: markup, admin: markup }, '/admin/xyz')
    expect(shown(missing)).toBe('root > admin > admin-notFound 404')
    expect(calls).toEqual([])
  })

  test('at an address without a route, the app hooks are asked and plugins cannot be', async () => {
    const hooks: Hooks = { before: [noted('app before', () => undefined)] }
    expect(shown(await ask({ hooks }, '/xyz'))).toBe('root > root-notFound 404')
    expect(calls).toEqual(['app before', 'root loader'])
    calls = []
    // One that only adds to the answer keeps nobody out.
    const after = definePlugin({ name: 'after', after: () => {} })
    expect(shown(await ask({ plugins: [after] }, '/xyz'))).toBe('root > root-notFound 404')
    calls = []
    const derive = definePlugin({ name: 'derive', derive: () => ({ tenant: 'acme' }) })
    for (const plugin of [gate, derive, { ...after, rust: { plugin: 'my_crate::after' } }])
      expect(shown(await ask({ hooks, plugins: [plugin] }, '/xyz'))).toBe('root-notFound 404')
    expect(calls).toEqual([])
  })

  test('a `timeout` that ends a check: nothing more is asked', async () => {
    const never = () => new Promise<undefined>(() => {})
    const page = { rules: { timeout: 20 } }
    const hooks: Hooks = { before: [noted('app before', () => undefined)] }
    const checking = await ask({ hooks, admin: { guard: never }, page }, '/admin/users')
    expect(shown(checking)).toBe('root-error 504')
    expect(calls).toEqual(['app before'])
    const loading = await ask({ hooks, page: { ...page, loader: never } }, '/admin/users')
    expect(shown(loading)).toBe('root > admin > admin-error 504')
  })
})

describe('the answer', () => {
  const parts = { admin: { guard: isAdmin } }
  /** The stores a page hands to the browser. */
  const state = (body: string): unknown => {
    const text = /<script type="application\/json" id="fyrqo-state">(.*?)<\/script>/.exec(body)?.[1]
    return text ? deserialize(JSON.parse(text)) : undefined
  }

  test('has nothing of the layout in the state for the browser', async () => {
    for (const path of ['/admin/users', '/admin/xyz']) {
      const seen = await ask(parts, path)
      expect(state(seen.body)).toEqual({ [kept.id]: { secret: 'none' } })
    }
    const admin = await ask(parts, '/admin/xyz', ADMIN)
    expect(state(admin.body)).toEqual({ [kept.id]: { secret: SECRET } })
  })

  test('is the same for a client navigation and for a prerendered page', async () => {
    for (const [headers, platform] of [[{ [NAV_HEADER]: '1' }], [{}, { prerender: true }]] as const)
      for (const [path, page] of [
        ['/admin/users', 'root > root-error 403'],
        ['/admin/xyz', 'root > root-notFound 404'],
      ] as const) {
        const seen = await ask(parts, path, headers, 'GET', platform)
        expect(shown(seen)).toBe(page)
        expectNothingOf(seen)
      }
  })
})
