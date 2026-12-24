import { describe, expect, test } from 'bun:test'
import { onlyAddresses } from '../../src/cli/path-checks.ts'
import { pathChecks } from '../../src/compiler/path-checks.ts'

/** The lines of the hook's body that compare the request's path, in an app with no page at `noPages`. */
const lines = (body: string, noPages?: string[]): number[] =>
  pathChecks(
    [
      {
        file: 'src/hooks.ts',
        source: `export const handle = async ({ ctx, resolve }) => {${body}\nreturn resolve(ctx)\n}`,
      },
    ],
    noPages && onlyAddresses(noPages),
  ).map((check) => check.line)

describe('what compares the path', () => {
  for (const check of [
    "if (ctx.url.pathname.startsWith('/admin')) refuse()",
    "if (ctx.url.pathname === '/admin') refuse()",
    "if ('/admin' != ctx.url.pathname) refuse()",
    "if (ctx.url.pathname === '/') refuse()",
    "if (ctx.url.pathname.includes('admin')) refuse()",
    "if (ctx.url.pathname.indexOf('/admin') === 0) refuse()",
    'if (ctx.url.pathname.match(/^\\/admin/)) refuse()',
    'if (/^\\/(admin|account)\\b/.test(ctx.url.pathname)) refuse()',
    'if (PRIVATE.has(ctx.url.pathname)) refuse()',
    'if (PRIVATE.includes(ctx.url.pathname)) refuse()',
    'if (PRIVATE.some((p) => ctx.url.pathname.startsWith(p))) refuse()',
    'if (ctx.url.pathname in PRIVATE) refuse()',
    "switch (ctx.url.pathname) { case '/admin': refuse() }",
    "if (ctx.url?.pathname!.startsWith('/admin')) refuse()",
    "if (ctx.url.pathname.toLowerCase().startsWith('/admin')) refuse()",
    "if (decodeURIComponent(ctx.url.pathname).startsWith('/admin')) refuse()",
    "if (ctx.url.pathname.split('/')[1] === 'admin') refuse()",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source code
    "if (`${ctx.request.method} ${ctx.url.pathname}` === 'GET /admin') refuse()",
    "if (new URL(ctx.request.url).pathname.startsWith('/admin')) refuse()",
    "const { pathname } = ctx.url; if (pathname.startsWith('/admin')) refuse()",
    "const { url: { pathname: path } } = ctx; if (path === '/admin') refuse()",
    "const [, section] = ctx.url.pathname.split('/'); if (section === 'admin') refuse()",
    "const url = new URL(ctx.request.url); if (url.pathname === '/admin') refuse()",
    "let path = ''; if (ctx.locals.user) { path = ctx.url.pathname } if (path === '/admin') refuse()",
    "const RULES = { '/admin': 'staff' }; if (RULES[ctx.url.pathname]) refuse()",
    "const RULES = new Map([['/admin', 'staff']]); if (RULES.get(ctx.url.pathname)) refuse()",
    "const ADMIN = new URLPattern({ pathname: '/admin/*' }); if (ADMIN.test(ctx.url)) refuse()",
    "if (new URLPattern('/admin/*').exec({ pathname: ctx.url.pathname })) refuse()",
    "if (ctx.url.href.includes('/admin')) refuse()",
  ])
    test(check, () => {
      expect(lines(`\n${check}`)).toEqual([2])
    })
})

describe('what does not', () => {
  for (const other of [
    'console.log(ctx.request.method, ctx.url.pathname)',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source code
    'log(`${ctx.request.method} ${ctx.url.pathname}`)',
    'metrics.count(ctx.url.pathname)',
    'const seen = {}; seen[ctx.url.pathname] = 1',
    'const cache = new Map(); const hit = cache.get(ctx.url.pathname)',
    "const TITLES = new Map([['home', 1]]); log(TITLES.get(ctx.url.pathname.length))",
    "if (ctx.url.href.includes('utm_source')) refuse()",
    'if (/^https:/.test(ctx.url.href)) refuse()',
    'if (ctx.url.pathname.length > 2048) refuse()',
    "if (ctx.url.pathname.endsWith('/')) refuse()",
    "if (ctx.url.pathname.endsWith('.png')) refuse()",
    'if (/\\.(png|jpe?g)$/.test(ctx.url.pathname)) refuse()',
    'const IMAGE = /\\.(png|jpe?g)$/; if (IMAGE.test(ctx.url.pathname)) refuse()',
    "switch (ctx.url.pathname) { case '/_fyrqo/x': refuse() }",
    "if (ctx.url.pathname.startsWith('/_fyrqo/')) refuse()",
    'const [, section] = ctx.url.pathname.split("/"); if (section === undefined) refuse()',
    'if (ctx.url.pathname !== ctx.url.pathname.toLowerCase()) refuse()',
    "if (localeRoute(ctx.url.href).id.startsWith('/admin')) refuse()",
    "if (ctx.route.id === '/admin') refuse()",
    "if (ctx.url.searchParams.get('tab') === 'users') refuse()",
    "if (ctx.url.host === 'acme.es') refuse()",
    "if (location.pathname === '/admin') refuse()",
    "const path = ctx.url.pathname; if (names.some((path) => path === 'admin')) refuse(path)",
    "for (const url of feeds) if (url.pathname === '/admin') refuse()",
  ])
    test(other, () => {
      expect(lines(`\n${other}`)).toEqual([])
    })
})

describe('an address where no page is', () => {
  const noPages = ['/openapi.json', '/docs/api', '/docs/api/billing']
  for (const check of [
    "if (ctx.url.pathname === '/docs/api') refuse()",
    "if (ctx.url.pathname === '/docs/api/billing') refuse()",
    "if (ctx.url.pathname.startsWith('/docs/api')) refuse()",
    "if (ctx.url.pathname.startsWith('/docs/api/')) refuse()",
    "if (['/openapi.json', '/docs/api'].includes(ctx.url.pathname)) refuse()",
    "const DOCS = '/docs/api'; const CLOSED = [DOCS, '/openapi.json']; if (CLOSED.includes(ctx.url.pathname)) refuse()",
    "const CLOSED = new Set(['/openapi.json', '/docs/api']); if (CLOSED.has(ctx.url.pathname)) refuse()",
    "switch (ctx.url.pathname) { case '/openapi.json': case '/docs/api': refuse(); default: }",
  ])
    test(check, () => {
      expect(lines(`\n${check}`, noPages)).toEqual([])
      expect(lines(`\n${check}`)).toEqual([2])
    })
})

describe('a page beside such an address', () => {
  const noPages = ['/openapi.json', '/docs/api']
  for (const check of [
    "if (ctx.url.pathname.startsWith('/docs')) refuse()",
    "if (ctx.url.pathname === '/docs/api-keys') refuse()",
    "if (ctx.url.pathname === '/docs/api/keys') refuse()",
    "if (ctx.url.pathname.split('/')[1] === 'docs') refuse()",
    "if (['/docs/api', '/admin'].includes(ctx.url.pathname)) refuse()",
    "if (['/docs/api', '/'].includes(ctx.url.pathname)) refuse()",
    "if (['/docs/api', ...PRIVATE].includes(ctx.url.pathname)) refuse()",
    "const CLOSED = new Set(['/docs/api', '/admin']); if (CLOSED.has(ctx.url.pathname)) refuse()",
    "const CLOSED = []; CLOSED.push('/admin'); if (CLOSED.includes(ctx.url.pathname)) refuse()",
    "const CLOSED = new Set(); CLOSED.add('/admin'); if (CLOSED.has(ctx.url.pathname)) refuse()",
    "const ADMIN = '/admin'; if (ctx.url.pathname.startsWith(ADMIN)) refuse()",
    "const HOME = '/'; if (ctx.url.pathname === HOME) refuse()",
    "let closed = '/docs/api'; if (strict) closed = '/admin'; if (ctx.url.pathname === closed) refuse()",
    "const at = '/docs/api'; if (PRIVATE.some((at) => ctx.url.pathname === at)) refuse()",
    "switch (ctx.url.pathname) { case '/docs/api': case '/admin': refuse() }",
    "switch (ctx.url.pathname) { case '/': refuse() }",
  ])
    test(check, () => {
      expect(lines(`\n${check}`, noPages)).toEqual([2])
    })

  test('in a list at the top of the file', () => {
    const found = (list: string): number[] => {
      const source = `export const CLOSED = ${list}
        export const handle = ({ ctx, resolve }) =>
          CLOSED.includes(ctx.url.pathname) ? refuse() : resolve(ctx)`
      return pathChecks([{ file: 'src/hooks.ts', source }], onlyAddresses(noPages)).map(
        (check) => check.line,
      )
    }
    expect(found("['/openapi.json', '/docs/api']")).toEqual([])
    expect(found("['/openapi.json', '/admin']")).toEqual([3])
  })

  test('the home page, unless it is such an address itself', () => {
    const home = "\nif (ctx.url.pathname === '/') refuse()"
    expect(lines(home, noPages)).toEqual([2])
    expect(lines(home, ['/'])).toEqual([])
  })
})

describe('across functions and files', () => {
  test('a helper that gets the path, by its own name for it', () => {
    const hooks = `import { isPrivate as closed } from './lib/access.ts'
      export const handle = async ({ ctx, resolve }) => {
        if (closed(ctx.url.pathname)) throw redirect('/login')
        return resolve(ctx)
      }`
    const access = `const SECTIONS = ['/admin', '/account']
      export const isPrivate = (path: string): boolean =>
        SECTIONS.some((s) => path === s || path.startsWith(s + '/'))
      export const isActive = (path: string): boolean => path === '/admin'`
    const files = [
      { file: 'src/hooks.ts', source: hooks },
      { file: 'src/lib/access.ts', source: access },
    ]
    const found = [{ file: 'src/lib/access.ts', line: 3 }]
    expect(pathChecks(files)).toEqual(found)
    expect(pathChecks([...files].reverse())).toEqual(found)
  })

  test('a helper that gets the URL or the context', () => {
    const source = `const isPrivate = (url) => url.pathname.startsWith('/admin')
      function inside(address) { return address.pathname === '/account' }
      function open({ url }) { return url.pathname === '/' }
      export const handle = ({ ctx, resolve }) => {
        if (isPrivate(ctx.url) || inside(ctx.url) || !open(ctx)) refuse()
        return resolve(ctx)
      }`
    expect(pathChecks([{ file: 'a.ts', source }]).map((c) => c.line)).toEqual([1, 2, 3])
  })

  test('not what the app itself makes of the path', () => {
    const source = `import { neutral } from './paths.ts'
      export const handle = ({ ctx, resolve }) => {
        if (neutral(ctx.url.pathname).startsWith('/admin')) refuse()
        return resolve(ctx)
      }`
    const paths = `export const neutral = (path) => path.slice(path.indexOf('/', 1))`
    const files = [
      { file: 'src/hooks.ts', source },
      { file: 'src/paths.ts', source: paths },
    ]
    expect(pathChecks(files)).toEqual([])
  })

  test('two checks on one line are one place', () => {
    const source = `const h = ({ url }) => url.pathname === '/a' || url.pathname === '/b'`
    expect(pathChecks([{ file: 'a.ts', source }])).toEqual([{ file: 'a.ts', line: 1 }])
  })
})
