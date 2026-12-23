/**
 * Which folder's error page a request gets, and what the folder asks of it first. The apps are scanned from files, as
 * the build does. What the layouts show to whom is in `error-page-access.test.ts`; the Rust runtime's cases are in
 * `crates/fyrqo/tests/error_pages.rs`.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import * as resolve from '#i18n/resolve'
import type { ErrorModule, LayoutModule, PageModule, RequestContext, Rules } from '#router'
import { layoutSource, pathRules } from '#router/rules'
import type { I18nLocale, I18nOptions } from '#spec'
import { type BoundaryFile, type ScanOptions, scanRoutes } from '../../src/router/scan.ts'
import type { AppOptions } from '../../src/server/app-types.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { error, json } from '../../src/server/index.ts'
import { SSRNode } from '../../src/server/runtime.ts'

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

const made = mkdtempSync(join(tmpdir(), 'fyrqo-error-folders-'))
afterAll(() => rmSync(made, { recursive: true, force: true }))

const isAdmin = (ctx: RequestContext): boolean => ctx.request.headers.get('x-user') === 'admin'
const ADMIN = { 'x-user': 'admin' }

/** A layout that shows its name, its params and `locals.user`, and is not for everybody: it has a loader. */
const layout = (
  name: string,
  parts: Partial<LayoutModule> & { rules?: Rules } = {},
): LayoutModule & { rules?: Rules } => ({
  loader: (ctx) => {
    calls.push(`${name} loader`)
    return `${JSON.stringify(ctx.params)} ${String(Reflect.get(ctx.locals, 'user') ?? 'nobody')}`
  },
  default: (p) => html(`<${name}>${String(p.data)}${inner(p.children)}</${name}>`),
  ...parts,
})
const page: PageModule & { rules?: Rules } = { default: () => html('<p>the page</p>') }
/** The error page of a file is named after it: `admin/+404`. */
const errorPage = (file: string): ErrorModule => ({
  default: (p) => html(`<p>${file.replace(/\.tsx$/, '')} ${p.status}</p>`),
})

type Module = LayoutModule | PageModule | ErrorModule | { GET: () => Response }
interface Files {
  [file: string]: Module | null
}
interface More {
  options?: Partial<AppOptions>
  hooks?: Hooks
  scan?: ScanOptions
}

/** An app of these files under `src/routes`; `null`: an error page. Each app counts its own rate limits. */
async function app(files: Files, more: More = {}) {
  const dir = mkdtempSync(join(made, 'routes-'))
  const modules = new Map<string, Module>()
  for (const [file, module] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), '')
    modules.set(file, module ?? errorPage(file))
  }
  const scan = await scanRoutes(dir, more.scan)
  const mod = (file: string) => modules.get(relative(dir, file)) as never
  const boundary = (b: BoundaryFile) => ({ page: mod(b.file), layouts: b.layouts.map(mod) })
  const both = (b: { error?: BoundaryFile; notFound?: BoundaryFile }) => ({
    ...(b.error ? { error: boundary(b.error) } : {}),
    ...(b.notFound ? { notFound: boundary(b.notFound) } : {}),
  })
  const sources = (layouts: string[]) => layouts.map((l) => layoutSource(dir, l))
  const handler = createHandler({
    manifest: { islands: {}, loader: '', router: '/router.js' },
    routes: scan.routes.map((r) => ({
      id: r.id,
      pattern: r.pattern as never,
      ...(r.page ? { page: mod(r.page) } : {}),
      ...(r.endpoint ? { endpoint: mod(r.endpoint) } : {}),
      layouts: r.layouts.map(mod),
      ...(r.ruleLayouts ? { ruleLayouts: r.ruleLayouts.map(mod) } : {}),
      layoutIds: sources(r.ruleLayouts ?? r.layouts),
      ...both(r),
    })),
    fallbacks: scan.fallbacks.map((f) => ({
      id: f.id,
      pattern: f.pattern,
      layoutIds: sources(f.layouts),
      ...both(f),
    })),
    hooks: { audit: () => {}, ...more.hooks },
    i18n: resolve,
    options: {
      builtins: [],
      trustedOrigins: [],
      dev: false,
      navigation: 'client',
      ...more.options,
    },
  })
  return async (path: string, init: RequestInit = {}) => {
    calls = []
    const headers = { accept: 'text/html', ...(init.headers as Record<string, string>) }
    const response = await handler(new Request(`http://localhost${path}`, { ...init, headers }))
    const body = await response.text()
    const [, name, status] = /<p>(\S+) (\d+)<\/p>/.exec(body) ?? []
    const around = [...body.matchAll(/<(root|admin|team|org)>/g)].map(([, layout]) => layout)
    return {
      status: response.status,
      headers: response.headers,
      body,
      /** The error page, and the layouts around it: `root > admin > admin/+error 403`. */
      shown: [...around, name ? `${name} ${status}` : `${response.status} plain`].join(' > '),
    }
  }
}

describe('the folders a route is in', () => {
  test('are those of its file: another group at the same URL is not around it', async () => {
    const files: Files = {
      '+layout.tsx': layout('root'),
      '+error.tsx': null,
      '(desk)/+error.tsx': null,
      '(desk)/desk/+page.tsx': page,
      '(vault)/+layout.tsx': layout('admin', { guard: isAdmin }),
      '(vault)/+error.tsx': null,
      '(vault)/vault/+page.tsx': { ...page, loader: () => error(409, 'Locked') } as PageModule,
    }
    const ask = await app(files)
    expect((await ask('/vault')).shown).toBe('root > +error 403')
    expect((await ask('/vault', { headers: ADMIN })).shown).toBe(
      'root > admin > (vault)/+error 409',
    )
    // Nor is its error page the one at the root, which is drawn on its own.
    const { '+error.tsx': _, ...bare } = files
    expect((await (await app(bare))('/vault')).shown).toBe('403 plain')
  })

  test('are those of an endpoint too, which `api.base` serves at another URL', async () => {
    const ask = await app(
      {
        '+error.tsx': null,
        'orgs/[org]/+layout.tsx': layout('org'),
        'orgs/[org]/+error.tsx': null,
        'orgs/[org]/team/+layout.tsx': layout('team', { guard: () => false }),
        'orgs/[org]/team/+error.tsx': null,
        'orgs/[org]/team/list/+page.tsx': page,
        'orgs/[org]/team/export/+server.ts': { GET: () => json([]) },
      },
      { scan: { apiBase: '/v1' } },
    )
    for (const path of ['/orgs/acme/team/list', '/v1/orgs/acme/team/export']) {
      const seen = await ask(path)
      expect([path, seen.shown]).toEqual([path, 'org > orgs/[org]/+error 403'])
      expect(seen.body).toContain('<org>{"org":"acme"}')
    }
  })

  test('give their params from the route, however the request came', async () => {
    const ask = await app(
      {
        '+layout.tsx': layout('root'),
        '+error.tsx': null,
        'orgs/[org]/+layout.tsx': layout('org'),
        'orgs/[org]/+error.tsx': null,
        'orgs/[org]/[team]/+layout.tsx': layout('team', { guard: () => false }),
        'orgs/[org]/[team]/+error.tsx': null,
        'orgs/[org]/[team]/+page.tsx': {
          ...page,
          action: () => null,
          rules: { bodyLimit: 100 },
        } as PageModule,
      },
      { options: { i18n: translated() } },
    )
    const form = {
      method: 'POST',
      body: 'a=1',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost' },
    }
    for (const [path, init] of [
      ['/orgs/a%20b/x', {}],
      ['/es/orgs/a%20b/x', {}],
      // Its body has no length, so the request the route gets is another one.
      ['/es/orgs/a%20b/x', form],
    ] as const)
      expect((await ask(path, init)).body).toContain('<org>{"org":"a b"}')
  })
})

describe('at an address without a route, the rules of a page in the folder come first', () => {
  const password = (ctx: RequestContext) => {
    calls.push('password')
    return ctx.request.headers.get('authorization') === 'right'
  }
  const RIGHT = { headers: { authorization: 'right' } }
  const files = (rules?: Rules): Files => ({
    '+layout.tsx': layout('root'),
    '+error.tsx': null,
    '+404.tsx': null,
    'admin/+layout.tsx': layout('admin', { guard: password, ...(rules ? { rules } : {}) }),
    'admin/+404.tsx': null,
    'admin/users/+page.tsx': page,
    'admin/team/+layout.tsx': layout('team', { guard: () => false }),
    'admin/team/+404.tsx': null,
  })
  const LIMIT = { limit: 2, window: 60 }

  test('its rate limit, which counts for the routes of the folder as well', async () => {
    const ask = await app(files({ rateLimit: LIMIT }))
    expect((await ask('/admin/a')).shown).toBe('root > +404 404')
    const right = await ask('/admin/b', RIGHT)
    expect(right.shown).toBe('root > admin > admin/+404 404')
    expect(right.headers.get('ratelimit')).toStartWith('"admin/+layout";r=0;')
    // The third: not even the right password is looked at, and the answer does not tell.
    const third = await ask('/admin/c', RIGHT)
    expect([third.status, third.shown, third.headers.get('ratelimit')]).toEqual([
      404,
      '+404 404',
      null,
    ])
    expect(calls).toEqual([])
    expect((await ask('/admin/users', RIGHT)).status).toBe(429)
    // Elsewhere nothing was counted.
    expect((await ask('/xyz')).shown).toBe('root > +404 404')
  })

  test('the limits of the config, each counted once for all the folders asked', async () => {
    const options = { rateLimit: { '/admin/**': LIMIT } }
    const ask = await app(files(), { options })
    for (const path of ['/admin/team/a', '/admin/team/b'])
      expect((await ask(path, RIGHT)).shown).toBe('root > admin > admin/+404 404')
    expect(calls).toEqual(['password', 'password', 'root loader', 'admin loader'])
    expect((await ask('/admin/team/c', RIGHT)).shown).toBe('+404 404')
    expect(calls).toEqual([])
  })

  test('its `bodyLimit`, by the length the request names and by what a check reads', async () => {
    const read = async ({ request }: RequestContext) => {
      calls.push(`read ${(await request.clone().text()).length}`)
    }
    const files: Files = {
      '+404.tsx': null,
      'admin/+layout.tsx': layout('admin', { before: [read], rules: { bodyLimit: 10 } }),
      'admin/+404.tsx': null,
      'admin/users/+page.tsx': page,
    }
    // The request as it is after the answer: what no check read is still there.
    const handle: Hooks['handle'] = async ({ ctx, resolve }) => {
      const response = await resolve(ctx)
      const left = await ctx.request.text().catch(() => 'nothing')
      response.headers.set('x-after', left)
      return response
    }
    const ask = await app(files, { hooks: { handle } })
    const send = (body: string, length = {}) =>
      ask('/admin/a', { method: 'POST', body, headers: length })
    const short = await send('a draft')
    expect([short.shown, short.headers.get('x-after')]).toEqual([
      'admin > admin/+404 404',
      'a draft',
    ])
    expect(calls).toEqual(['read 7', 'admin loader'])
    for (const length of [{ 'content-length': '40' }, {}]) {
      const long = await send('x'.repeat(40), length)
      expect([long.status, long.shown]).toEqual([404, '+404 404'])
      expect(calls).toEqual([])
    }
  })

  test('its `timeout` ends the asking', async () => {
    const hangs = () => new Promise<boolean>(() => calls.push('hangs'))
    const options = { rules: pathRules({ '/admin/**': { timeout: 20 } }) }
    const ask = await app(
      {
        '+layout.tsx': layout('root', { guard: () => calls.push('root guard') > 0 }),
        '+404.tsx': null,
        'admin/+layout.tsx': layout('admin', { guard: hangs }),
        'admin/+404.tsx': null,
      },
      { options },
    )
    const seen = await ask('/admin/xyz')
    expect([seen.status, seen.shown]).toEqual([404, '+404 404'])
    expect(calls).toEqual(['root guard', 'hangs'])
  })

  test('a limit whose store is down is counted by the server, and closes the folders past it', async () => {
    const kv = {
      get: () => Promise.reject(new Error('the store is down')),
      set: () => Promise.reject(new Error('the store is down')),
      delete: () => Promise.resolve(),
    }
    const ask = await app(files({ rateLimit: LIMIT }), { hooks: { drivers: { kv } } })
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const path of ['/admin/a', '/admin/b'])
        expect((await ask(path, RIGHT)).shown).toBe('root > admin > admin/+404 404')
      calls.length = 0
      expect((await ask('/admin/c', RIGHT)).shown).toBe('+404 404')
      expect(calls).toEqual([])
      expect(log.mock.calls).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })
})

describe('what the hooks of a folder leave', () => {
  const files = (parts: Partial<LayoutModule>): Files => ({
    '+layout.tsx': layout('root'),
    '+error.tsx': null,
    '+404.tsx': null,
    'admin/+layout.tsx': layout('admin', parts),
    'admin/+error.tsx': null,
    'admin/+404.tsx': null,
    'admin/users/+page.tsx': page,
  })
  const greet = () => ({ locals: { user: 'Ada' } })

  test('on `locals` goes when the folder is closed', async () => {
    const refuse = (ctx: RequestContext) => (isAdmin(ctx) ? undefined : error(403))
    const ask = await app(files({ before: [greet, refuse] }))
    expect((await ask('/admin/xyz')).body).toContain('<root>{} nobody')
    expect((await ask('/admin/xyz', { headers: ADMIN })).body).toContain('<admin>{} Ada')
  })

  test('is asked for once, also when an `after` hook fails', async () => {
    const note = (name: string) => () => void calls.push(name)
    const after = () => {
      throw new Error('the after hook')
    }
    const ask = await app(files({ guard: () => false }), {
      hooks: { before: [note('app before')], after: [after] },
    })
    expect((await ask('/admin/users')).shown).toBe('root > +error 500')
    // Once on the way to the page, and once for the root, whose layout is around both error pages.
    expect(calls).toEqual(['app before', 'app before', 'root loader', 'root loader'])
  })
})

/** English at `/`, Spanish at `/es`. */
function translated(): I18nOptions {
  const locale = (code: string, og: string): I18nLocale => ({
    code,
    name: code,
    dir: 'ltr',
    og,
    plural: { categories: ['other'], expr: '0' },
  })
  return {
    source: 'en',
    locales: [locale('en', 'en_US'), locale('es', 'es_ES')],
    routing: 'prefix-except-source',
    queryParam: 'lang',
    detect: ['url'],
    cookie: false,
    catalogs: { en: [], es: [] },
  }
}
