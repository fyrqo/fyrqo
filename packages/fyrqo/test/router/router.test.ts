import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { RouteDef } from '../../src/router/index.ts'
import {
  buildPath,
  compilePattern,
  createMatcher,
  createPrefixMatcher,
  fileFor,
} from '../../src/router/index.ts'
import { folderParams } from '../../src/router/match.ts'
import { importPath, scanRoutes } from '../../src/router/scan.ts'

const def = (pattern: string): RouteDef => ({ id: pattern, pattern, layouts: [] })

describe('matching', () => {
  test('an address that a route has as it is leads where its pattern does', () => {
    const parts = ['a', 'b', 'über', 'x.y', '[id]', '[[lang]]', '[...rest]']
    const patterns = ['/', ...parts.flatMap((p) => [`/${p}`, ...parts.map((q) => `/${p}/${q}`)])]
    // In both orders, and with one of them twice: a slash at the end goes by the patterns alone.
    for (const list of [patterns, [...patterns].reverse(), ['/a', '/a', '/[id]', '/[[lang]]/a']]) {
      const match = createMatcher(list.map(def))
      for (const path of ['/a', '/b', '/%C3%BCber', '/x.y', '/xxy', '/a/b', '/b/%C3%BCber', '/a/c'])
        expect([path, match(path)]).toEqual([path, match(`${path}/`)])
    }
  })

  test('prefers static over param over rest', () => {
    const match = createMatcher([
      def('/blog/[...rest]'),
      def('/blog/[slug]'),
      def('/blog/new'),
      def('/'),
    ])
    expect(match('/')?.route.pattern).toBe('/')
    expect(match('/blog/new')?.route.pattern).toBe('/blog/new')
    expect(match('/blog/hello')?.params).toEqual({ slug: 'hello' })
    expect(match('/blog/a/b')?.params).toEqual({ rest: 'a/b' })
    expect(match('/blog')?.params).toEqual({ rest: '' })
    expect(match('/nope')).toBeNull()
  })

  test('decodes params and escapes static segments', () => {
    const match = createMatcher([def('/files/[name]'), def('/a.b')])
    expect(match('/files/hello%20world')?.params).toEqual({ name: 'hello world' })
    expect(match('/a.b')).not.toBeNull()
    expect(match('/axb')).toBeNull()
    expect(compilePattern('/x/[id]').keys).toEqual(['id'])
  })

  test('optional [[param]] segments', () => {
    const match = createMatcher([
      def('/[[lang]]/about'),
      def('/shop/[[page]]'),
      def('/[[lang]]/docs/[slug]'),
    ])
    expect(match('/about')?.params).toEqual({})
    expect(match('/fr/about')?.params).toEqual({ lang: 'fr' })
    expect(match('/shop')?.params).toEqual({})
    expect(match('/shop/2')?.params).toEqual({ page: '2' })
    expect(match('/docs/intro')?.params).toEqual({ slug: 'intro' })
    expect(match('/de/docs/intro')?.params).toEqual({ lang: 'de', slug: 'intro' })
    expect(match('/fr/de/about')).toBeNull()
    // A required param beats an optional one for the same URL.
    expect(createMatcher([def('/x/[[a]]'), def('/x/[b]')])('/x/1')?.params).toEqual({ b: '1' })
    expect(buildPath('/[[lang]]/about', {})).toBe('/about')
    expect(buildPath('/[[lang]]/about', { lang: 'fr' })).toBe('/fr/about')
    expect(buildPath('/shop/[[page]]', {})).toBe('/shop')
  })

  test('an index route beats a sibling optional or rest segment that matches nothing', () => {
    const table = [
      def('/catalog'),
      def('/catalog/[...path]'),
      def('/books'),
      def('/books/[[edition]]'),
      def('/books/[id]/[[part]]'),
      def('/books/[id]'),
      def('/'),
      def('/[[lang]]'),
    ]
    // The same answers whatever order the routes are declared in.
    for (const routes of [table, [...table].reverse()]) {
      const match = createMatcher(routes)
      expect(match('/catalog')?.route.pattern).toBe('/catalog')
      expect(match('/catalog/')?.route.pattern).toBe('/catalog')
      expect(match('/catalog/a/b')?.params).toEqual({ path: 'a/b' })
      expect(match('/books')?.route.pattern).toBe('/books')
      expect(match('/books/2')?.params).toEqual({ id: '2' })
      expect(match('/books/2/x')?.params).toEqual({ id: '2', part: 'x' })
      expect(match('/')?.route.pattern).toBe('/')
      expect(match('/fr')?.params).toEqual({ lang: 'fr' })
    }
    // Without an index route, the optional or rest route still takes the bare path.
    const alone = createMatcher([def('/catalog/[...path]'), def('/books/[[edition]]')])
    expect(alone('/catalog')?.params).toEqual({ path: '' })
    expect(alone('/books')?.params).toEqual({})
  })

  test('a built path matches back to the same params', () => {
    const routes = [def('/record/[id]'), def('/[[lang]]/about'), def('/docs/[...rest]')]
    const match = createMatcher(routes)
    const cases: [string, Record<string, string>][] = [
      ['/record/[id]', { id: 'north/south' }],
      ['/record/[id]', { id: 'a b?#%' }],
      ['/[[lang]]/about', { lang: 'x/y' }],
      ['/docs/[...rest]', { rest: 'a/b c/%' }],
    ]
    for (const [pattern, params] of cases) {
      const path = buildPath(pattern, params)
      expect(match(path)?.route.pattern).toBe(pattern)
      expect(match(path)?.params).toEqual(params)
    }
    // One segment for a single param; a catch-all keeps its separators.
    expect(buildPath('/record/[id]', { id: 'north/south' })).toBe('/record/north%2Fsouth')
    expect(buildPath('/docs/[...rest]', { rest: 'a/b' })).toBe('/docs/a/b')
  })

  test('buildPath fills params', () => {
    expect(buildPath('/blog/[slug]', { slug: 'a b' })).toBe('/blog/a%20b')
    expect(buildPath('/docs/[...rest]', { rest: 'x/y' })).toBe('/docs/x/y')
    expect(buildPath('/', {})).toBe('/')
    expect(() => buildPath('/[id]', {})).toThrow('Missing param')
    expect(buildPath('/docs/[...rest]', { rest: 'a//' })).toBe('/docs/a')
    expect(buildPath('/[...rest]', { rest: '//' })).toBe('/')
    // Trailing slashes are trimmed in linear time (the regex was quadratic on a long run).
    const start = performance.now()
    expect(buildPath('/[...rest]', { rest: `${'/'.repeat(100_000)}x` })).toHaveLength(100_002)
    expect(performance.now() - start).toBeLessThan(250)
  })
})

describe('scanning', () => {
  const dir = join(import.meta.dir, '.routes')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('finds pages, layouts, endpoints, groups and 404', async () => {
    const files = [
      '+layout.tsx',
      '+page.tsx',
      '+404.tsx',
      'blog/+layout.tsx',
      'blog/[slug]/+page.tsx',
      '(marketing)/about/+page.tsx',
      'api/hello/+server.ts',
      'blog/helper.ts',
      '+error.tsx',
      'blog/+error.tsx',
      'blog/[slug]/+404.tsx',
      'blog/+loading.tsx',
    ]
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true })
      writeFileSync(join(dir, f), '')
    }
    const { routes, notFound, fallbacks, loading } = await scanRoutes(dir)
    const byId = Object.fromEntries(routes.map((r) => [r.id, r]))
    expect(Object.keys(byId).sort()).toEqual(['(marketing)/about', '/', 'api/hello', 'blog/[slug]'])
    expect(byId['(marketing)/about']?.pattern).toBe('/about')
    expect(byId['blog/[slug]']?.layouts.map((l) => l.slice(dir.length))).toEqual([
      '/+layout.tsx',
      '/blog/+layout.tsx',
    ])
    expect(byId['api/hello']?.endpoint).toEndWith('+server.ts')
    expect(byId['api/hello']?.layouts).toEqual([])
    expect(notFound).toEndWith('+404.tsx')
    // Nearest boundaries, with the layouts above them.
    const slug = byId['blog/[slug]']
    expect(slug?.error?.file).toEndWith('/blog/+error.tsx')
    expect(slug?.error?.layouts.map((l) => l.slice(dir.length))).toEqual([
      '/+layout.tsx',
      '/blog/+layout.tsx',
    ])
    expect(slug?.notFound?.file).toEndWith('/blog/[slug]/+404.tsx')
    expect(byId['(marketing)/about']?.error?.file).toBe(join(dir, '+error.tsx'))
    expect(byId['(marketing)/about']?.notFound?.file).toBe(join(dir, '+404.tsx'))
    // Unmatched URLs: deepest folder first.
    expect(fallbacks.map((f) => f.pattern)).toEqual([
      '/api/hello',
      '/blog/[slug]',
      '/about',
      '/blog',
      '/',
    ])
    expect(fallbacks[3]?.error?.file).toEndWith('/blog/+error.tsx')
    expect(createPrefixMatcher('/blog/[slug]')('/blog/x/y')).toBe(true)
    expect(createPrefixMatcher('/blog')('/blogger')).toBe(false)
    expect(createPrefixMatcher('/')('/anything')).toBe(true)
    expect(folderParams('/blog/[slug]').at('/blog/a%20b/y')).toEqual({ slug: 'a b' })
    expect(folderParams('/[[lang]]/docs/[...path]').at('/docs')).toEqual({ path: '' })
    expect(folderParams('/').at('/anything')).toEqual({})
    // Not inside the folder, and a param that cannot be decoded.
    expect(folderParams('/blog').at('/blogger')).toBeNull()
    expect(folderParams('/blog/[slug]').at('/blog/%E0')).toBeNull()
    // Those of a route in it.
    const params = { team: 'a', user: 'b' }
    expect(folderParams('/[team]').of(params)).toEqual({ team: 'a' })
    expect(folderParams('/[[lang]]/[team]').of(params)).toEqual({ team: 'a' })
    // +loading: nearest one per page, plus the list for the client router.
    expect(slug?.loading).toEndWith('/blog/+loading.tsx')
    expect(byId['(marketing)/about']?.loading).toBeUndefined()
    expect(loading.map((l) => l.pattern)).toEqual(['/blog'])
    expect(importPath('/a/b', '/a/c/d.ts')).toBe('../c/d.ts')
    expect(importPath('/a', '/a/d.ts')).toBe('./d.ts')
  })
})

test('static Unicode segments round trip, malformed or ambiguous patterns fail during the scan', async () => {
  const path = buildPath('/café/[id]', { id: 'a b' })
  expect(path).toBe('/caf%C3%A9/a%20b')
  expect(createMatcher([def('/café/[id]')])(path)?.params).toEqual({ id: 'a b' })
  const dir = join(import.meta.dir, '.bad-routes')
  const page = (at: string) => {
    mkdirSync(join(dir, at), { recursive: true })
    writeFileSync(join(dir, at, '+page.tsx'), '')
  }
  try {
    page('[post-id]')
    await expect(scanRoutes(dir)).rejects.toThrow('Invalid route segment')
    rmSync(join(dir, '[post-id]'), { recursive: true })
    page('dup/[a]')
    page('dup/[b]')
    await expect(scanRoutes(dir)).rejects.toThrow('Conflicting routes')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('the file of a prerendered address', () => {
  test('is named as a file server looks for it: by the decoded address', () => {
    expect(fileFor('/')).toBe('index.html')
    expect(fileFor('/about')).toBe('about.html')
    expect(fileFor('/feed.xml', false)).toBe('feed.xml')
    expect(fileFor('/ar/%D8%AD%D9%88%D9%84')).toBe('ar/حول.html')
    expect(fileFor('/%c3%bcber-uns')).toBe('über-uns.html')
    expect(fileFor(buildPath('/items/[name]', { name: 'a b' }))).toBe('items/a b.html')
    expect(fileFor(buildPath('/tags/[tag]', { tag: "c++ & 50% (it's)" }))).toBe(
      "tags/c++ & 50% (it's).html",
    )
    expect(fileFor('/files/r%C3%A9sum%C3%A9.txt', false)).toBe('files/résumé.txt')
  })

  test('keeps an escape where the character is no part of a file name everywhere', () => {
    for (const [char, code] of [
      ['/', '%2F'],
      ['\\', '%5C'],
      [':', '%3A'],
      ['?', '%3F'],
      ['#', '%23'],
      ['"', '%22'],
      ['<', '%3C'],
      ['>', '%3E'],
      ['|', '%7C'],
      ['\n', '%0A'],
      ['\u007f', '%7F'],
    ] as const) {
      expect(fileFor(buildPath('/x/[y]', { y: `é${char}é` }))).toBe(`x/é${code}é.html`)
      expect(fileFor(`/a${code.toLowerCase()}b.txt`, false)).toBe(`a${code}b.txt`)
    }
    // Windows takes a dot or a space off the end of a name, and `..` is another folder.
    expect(fileFor('/a%2Ab/c%2E/d%20/e')).toBe('a%2Ab/c%2E/d%20/e.html')
    expect(fileFor('/%2E%2E/b%2e.')).toBe('%2E%2E/b%2E..html')
    expect(fileFor('/feed%20', false)).toBe('feed%20')
  })

  test('two addresses never share a file, and an address without escapes keeps its name', () => {
    expect(fileFor('/a%3Ab')).toBe('a%3Ab.html')
    expect(fileFor('/a%253Ab')).toBe('a%253Ab.html')
    expect(fileFor('/a%25%33%41b')).toBe('a%253Ab.html')
    expect(fileFor('/a%253%41b')).toBe('a%253Ab.html')
    expect(fileFor('/100%25')).toBe('100%.html')
    for (const path of ['/a:b', '/a*b', '/v1./x', '/~me/@you', '/100%', '/[a]'])
      expect(fileFor(path)).toBe(`${path.slice(1)}.html`)
    // Not UTF-8: no character to name.
    expect(fileFor('/caf%E9/%C3%A9')).toBe('caf%E9/%C3%A9.html')
  })
})
