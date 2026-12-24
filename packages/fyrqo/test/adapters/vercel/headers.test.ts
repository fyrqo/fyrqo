import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyHeaderRules, type HeaderRule } from '#config/headers'
import { vercelAdapter } from '../../../src/adapters/vercel/index.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

interface Route {
  handle?: string
  src?: string
  headers?: Record<string, string>
  dest?: string
  continue?: boolean
  status?: number
}

interface Config {
  routes: Route[]
  overrides: Record<string, { path?: string; contentType: string }>
}

/** Builds the Vercel output of an app with these static `files`, prerendered pages and header rules. */
async function output(
  files: string[],
  prerendered: string[],
  headers: HeaderRule[],
  trailingSlash?: 'never' | 'always' | 'ignore',
): Promise<Config> {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-vercel-headers-'))
  roots.push(root)
  const outDir = join(root, 'dist')
  const clientDir = join(outDir, 'client')
  for (const file of files) {
    mkdirSync(dirname(join(clientDir, file)), { recursive: true })
    writeFileSync(join(clientDir, file), '')
  }
  const serverEntry = join(outDir, 'server.js')
  writeFileSync(serverEntry, 'export const handler = () => new Response("ok")\n')
  await vercelAdapter().build({
    root,
    outDir,
    clientDir,
    serverEntry,
    prerendered,
    headers,
    ...(trailingSlash ? { trailingSlash } : {}),
    log: () => {},
  })
  return JSON.parse(readFileSync(join(root, '.vercel', 'output', 'config.json'), 'utf8'))
}

/**
 * The headers Vercel's CDN adds to a static file at `path`, as its router applies the routes after `hit`: every
 * route whose `src` matches, in order, a later one replacing a header of the same name.
 */
function fromCdn(routes: Route[], path: string): Record<string, string> {
  const out = new Headers()
  const hit = routes.findIndex((r) => r.handle === 'hit')
  for (const route of routes.slice(hit + 1))
    if (route.src && new RegExp(route.src).test(path))
      for (const [name, value] of Object.entries(route.headers ?? {})) out.set(name, value)
  return Object.fromEntries(out)
}

/** The same rules as the function applies them to a response of its own. */
function fromFunction(rules: HeaderRule[], path: string): Record<string, string> {
  const out = new Headers()
  applyHeaderRules(out, path, rules)
  return Object.fromEntries(out)
}

describe('a header one rule sets and a later one removes', () => {
  const rules: HeaderRule[] = [
    { path: '/*', set: { 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex' } },
    // Pages meant to be embedded: the frame header goes, the other stays.
    { path: '/embed/*', remove: ['x-frame-options'] },
    { path: '/embed/partners/*', set: { 'X-Frame-Options': 'SAMEORIGIN' } },
    { path: '/open', remove: ['X-Robots-Tag', 'X-Frame-Options'] },
  ]
  const files = ['logo.svg', 'embed/widget.html', 'embed/partners/card.html', 'open.html']
  const paths = [
    '/logo.svg',
    '/embed/',
    '/embed/partners/',
    '/embed/widget',
    '/embed/partners/card',
    '/open',
    '/embedded',
  ]

  test('static files get what the function’s responses get, on every path', async () => {
    const { routes } = await output(
      files,
      ['/embed/widget', '/embed/partners/card', '/open'],
      rules,
    )
    for (const path of paths)
      expect([path, fromCdn(routes, path)]).toEqual([path, fromFunction(rules, path)])
    // Spelled out for the path the removal is for.
    expect(fromCdn(routes, '/embed/widget')).toEqual({ 'x-robots-tag': 'noindex' })
    expect(fromCdn(routes, '/open')).toEqual({})
  })

  test('is written as routes that set, never as a removal: the rule that sets steps aside', async () => {
    const { routes } = await output(files, [], rules)
    const hit = routes.findIndex((r) => r.handle === 'hit')
    expect(routes.slice(hit + 1)).toEqual([
      {
        src: '^(?!(?:/embed/.+|/open(?:/.*)?)$)/.*$',
        headers: { 'X-Frame-Options': 'DENY' },
        continue: true,
      },
      {
        src: '^(?!(?:/open(?:/.*)?)$)/.*$',
        headers: { 'X-Robots-Tag': 'noindex' },
        continue: true,
      },
      {
        src: '^/embed/partners/.+$',
        headers: { 'X-Frame-Options': 'SAMEORIGIN' },
        continue: true,
      },
    ])
  })

  test('a header removed everywhere it is set reaches no file, and the build files’ rule stays first', async () => {
    const all: HeaderRule[] = [
      { path: '/*', set: { 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex' } },
      { path: '/docs/*', set: { 'X-Frame-Options': 'SAMEORIGIN' } },
      // A rule's own removal comes after what it sets.
      { path: '/docs/a', set: { 'X-Robots-Tag': 'all', 'X-Debug': '1' }, remove: ['x-debug'] },
      { path: '/*', remove: ['X-Frame-Options'] },
    ]
    const { routes } = await output(['docs/a.html', 'logo.svg'], ['/docs/a'], all)
    for (const path of ['/docs/a', '/docs/b', '/logo.svg', '/_fyrqo/app.js']) {
      expect([path, fromCdn(routes, path)]).toEqual([path, fromFunction(all, path)])
      expect(fromCdn(routes, path)).not.toHaveProperty('x-frame-options')
    }
    expect(fromCdn(routes, '/docs/a')).toEqual({ 'x-robots-tag': 'all' })
    // The adapter puts the first route before the filesystem: it must be the hashed files' in any configuration.
    expect(routes[0]).toEqual({
      src: '^/_fyrqo/.+$',
      headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
      continue: true,
    })
    expect(routes[1]).toEqual({ handle: 'filesystem' })
  })

  test('a trailing wildcard requires a segment even without a header removal', async () => {
    const plain: HeaderRule[] = [
      { path: '/*', set: { 'X-Robots-Tag': 'noindex' } },
      { path: '/docs/*', set: { 'X-Robots-Tag': 'all' }, remove: ['X-Debug'] },
    ]
    const { routes } = await output(['docs/a.html'], [], plain)
    const hit = routes.findIndex((r) => r.handle === 'hit')
    expect(routes.slice(hit + 1)).toEqual([
      { src: '^/.*$', headers: { 'X-Robots-Tag': 'noindex' }, continue: true },
      { src: '^/docs/.+$', headers: { 'X-Robots-Tag': 'all' }, continue: true },
    ])
  })
})

test('a prerendered page: its file, and the address the CDN finds it by, decoded', async () => {
  const pages = {
    'index.html': '/',
    'about.html': '/about',
    'ar/حول.html': '/ar/%D8%AD%D9%88%D9%84',
    'items/a b.html': '/items/a%20b',
    'items/a%3Ab.html': '/items/a%3Ab',
    // An escaped slash is no folder's: `/items/a/b` is another address.
    'items/a%2Fb.html': '/items/a%2Fb',
    '%E9.html': '/%E9',
  }
  const { overrides } = await output(Object.keys(pages), Object.values(pages), [])
  expect(Object.fromEntries(Object.entries(overrides).map(([f, o]) => [f, o.path]))).toEqual({
    'about.html': 'about',
    'ar/حول.html': 'ar/حول',
    'items/a b.html': 'items/a b',
    'items/a%3Ab.html': 'items/a:b',
    'items/a%2Fb.html': 'items/a%2Fb',
    '%E9.html': '%E9',
  })
})

test('a prerendered endpoint without an ending: the CDN is told its type', async () => {
  const rule = {
    path: '/api/plans',
    exact: true,
    set: { 'content-type': 'application/json', 'x-own': '1' },
  }
  const { overrides, routes } = await output(['api/plans', 'about.html'], ['/about'], [rule])
  expect(overrides).toEqual({
    'about.html': { path: 'about', contentType: 'text/html; charset=utf-8' },
    'api/plans': { contentType: 'application/json' },
  })
  expect(fromCdn(routes, '/api/plans')).toEqual(rule.set)
  expect(fromCdn(routes, '/api/plans/pro')).toEqual({})
})

describe('app.trailingSlash on the CDN', () => {
  test('always: prerendered pages are sent to the URL with the slash before the CDN serves them', async () => {
    const { routes } = await output(['about.html'], ['/about'], [], 'always')
    const first = routes.findIndex((r) => r.handle === 'filesystem')
    const redirects = routes.slice(0, first).filter((r) => r.status === 308)
    expect(redirects).toHaveLength(1)
    const re = new RegExp(redirects[0]?.src ?? '$^')
    expect('/about'.replace(re, redirects[0]?.headers?.Location ?? '')).toBe('/about/')
    expect('/blog/hi'.replace(re, redirects[0]?.headers?.Location ?? '')).toBe('/blog/hi/')
    for (const path of ['/', '/about/', '/feed.xml', '/_fyrqo/app-1.js', '/_fyrqo/ch/chat'])
      expect(re.test(path), path).toBe(false)
  })

  test('never and ignore add no route: a path with a slash reaches the function, which applies the rule', async () => {
    for (const mode of [undefined, 'never', 'ignore'] as const)
      expect(
        (await output(['about.html'], ['/about'], [], mode)).routes.some((r) => r.status),
      ).toBe(false)
  })
})

describe('a removal the CDN cannot follow stops the build', () => {
  test('a header Vercel adds to static files itself, removed where there are static files', async () => {
    const build = output(
      ['downloads/a.csv', 'downloads/b.csv', 'logo.svg'],
      [],
      [{ path: '/downloads/*', remove: ['Cache-Control'] }],
    )
    await expect(build).rejects.toThrow(
      'fyrqo/adapters/vercel: headers["/downloads/*"] removes Cache-Control, which Vercel adds to the static files it serves and a route cannot take away: /downloads/a.csv, /downloads/b.csv',
    )
  })

  test('also when it only takes back what an earlier rule set: the CDN’s own value would show', async () => {
    const build = output(
      ['about.html'],
      ['/about'],
      [
        { path: '/*', set: { 'Cache-Control': 'public, max-age=60' } },
        { path: '/about', remove: ['cache-control'] },
      ],
    )
    await expect(build).rejects.toThrow('headers["/about"] removes cache-control')
    await expect(build).rejects.toThrow(': /about')
  })

  test('not where the rule meets no static file, nor when a later rule sets the header again', async () => {
    const { routes } = await output(
      ['logo.svg', 'api-docs/index.html'],
      [],
      [
        // The function's own responses only.
        { path: '/api/*', remove: ['Cache-Control', 'ETag'] },
        { path: '/api-docs/*', remove: ['Cache-Control'] },
        { path: '/api-docs/*', set: { 'Cache-Control': 'no-cache' } },
        // A header the CDN does not add: nothing to take away from a static file.
        { path: '/*', remove: ['X-Debug'] },
      ],
    )
    expect(fromCdn(routes, '/api-docs/index.html')).toEqual({ 'cache-control': 'no-cache' })
  })
})
