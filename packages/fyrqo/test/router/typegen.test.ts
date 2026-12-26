import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { patterns } from '../../../../scripts/gen-route-fixtures.ts'
import { href, searchString } from '../../src/router/href.ts'
import { layoutId, patternParams, routeTypes, scanRoutes } from '../../src/router/scan.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-typegen-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function app(files: string[]): string {
  const dir = mkdtempSync(join(root, 'app-'))
  for (const f of files) {
    const file = join(dir, 'src', 'routes', f)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'export {}\n')
  }
  return dir
}

describe('patternParams', () => {
  test('follows the matcher for every shared fixture pattern', () => {
    const got = Object.fromEntries(patterns.map((p) => [p, patternParams(p)]))
    expect(got).toEqual({
      '/': [],
      '/about': [],
      '/blog': [],
      '/blog/[slug]': [{ name: 'slug', kind: 'required' }],
      '/blog/new': [],
      '/docs/[...path]': [{ name: 'path', kind: 'rest' }],
      '/docs/[...path]/edit': [{ name: 'path', kind: 'rest' }],
      '/[[lang]]/pricing': [{ name: 'lang', kind: 'optional' }],
      '/users/[id]/posts/[post]': [
        { name: 'id', kind: 'required' },
        { name: 'post', kind: 'required' },
      ],
      // Only *contains* brackets: a static segment to the matcher.
      '/files/[name].txt': [],
      '/a.b/[x]': [{ name: 'x', kind: 'required' }],
      '/[org]/[repo]': [
        { name: 'org', kind: 'required' },
        { name: 'repo', kind: 'required' },
      ],
      '/[org]/settings': [{ name: 'org', kind: 'required' }],
      '/shop/[[category]]/[item]': [
        { name: 'category', kind: 'optional' },
        { name: 'item', kind: 'required' },
      ],
      '/catalog/[...path]': [{ name: 'path', kind: 'rest' }],
      '/catalog': [],
      '/books/[[edition]]': [{ name: 'edition', kind: 'optional' }],
      '/books': [],
      '/record/[id]': [{ name: 'id', kind: 'required' }],
      '/names/[__proto__]/[toString]': [
        { name: '__proto__', kind: 'required' },
        { name: 'toString', kind: 'required' },
      ],
    })
  })
})

describe('routeTypes', () => {
  test('routes by pattern, layouts by folder with groups, endpoints, channels', async () => {
    const dir = app([
      '+layout.tsx',
      '+page.tsx',
      '(app)/+layout.tsx',
      '(app)/dashboard/+page.tsx',
      'blog/+layout.tsx',
      'blog/[slug]/+page.tsx',
      'blog/[slug]/+server.ts',
      'docs/[...path]/+page.tsx',
      '[[lang]]/pricing/+page.tsx',
      'api/users/[id]/+server.ts',
      'files/name.txt/+server.ts',
    ])
    const routesDir = join(dir, 'src', 'routes')
    const text = routeTypes(await scanRoutes(routesDir), {
      routesDir,
      outDir: join(dir, '.fyrqo', 'types'),
      channels: [{ name: 'chat', file: join(dir, 'src', 'channels', 'chat.ts') }],
    })
    expect(text).toMatchSnapshot()
  })

  test('an app without routes or channels still declares the interfaces', async () => {
    const dir = app([])
    mkdirSync(join(dir, 'src', 'routes'), { recursive: true })
    const routesDir = join(dir, 'src', 'routes')
    const text = routeTypes(await scanRoutes(routesDir), {
      routesDir,
      outDir: join(dir, '.fyrqo', 'types'),
    })
    expect(text).toContain('interface Routes {\n  }')
    expect(text).not.toContain('fyrqo/realtime')
  })

  test('layout ids keep route groups', () => {
    expect(layoutId('/r', '/r/+layout.tsx')).toBe('/')
    expect(layoutId('/r', '/r/(app)/+layout.tsx')).toBe('/(app)')
    expect(layoutId('/r', '/r/blog/(x)/+layout.tsx')).toBe('/blog/(x)')
  })
})

describe('href', () => {
  test('fills params, appends search and hash', () => {
    const h = href as (r: string, p?: Record<string, string>, o?: object) => string
    expect(h('/blog/[slug]', { slug: 'hello world' })).toBe('/blog/hello%20world')
    expect(h('/docs/[...path]', { path: 'a/b' })).toBe('/docs/a/b')
    expect(h('/docs/[...path]', { path: '' })).toBe('/docs')
    expect(h('/[[lang]]/pricing', {})).toBe('/pricing')
    expect(h('/[[lang]]/pricing', { lang: 'fr' })).toBe('/fr/pricing')
    expect(h('/blog', {}, { search: { page: 2 }, hash: 'top' })).toBe('/blog?page=2#top')
    expect(h('/about')).toBe('/about')
    expect(() => h('/blog/[slug]', {})).toThrow('Missing param "slug" for /blog/[slug]')
  })

  test('searchString skips undefined and null, repeats arrays', () => {
    expect(searchString({})).toBe('')
    expect(searchString({ a: undefined, b: null })).toBe('')
    expect(searchString({ t: ['x', 'y'], n: 0, f: false })).toBe('?t=x&t=y&n=0&f=false')
  })
})
