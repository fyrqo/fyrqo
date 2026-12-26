/**
 * Writes `crates/fyrqo/tests/fixtures/routes.json`: route patterns, paths, and what the TS
 * matcher returns for each. The Rust matcher must return the same (`cargo test`); the TS test
 * checks the file still matches the TS matcher.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtAddress } from '../packages/fyrqo/src/config/paths.ts'
import { href, searchString } from '../packages/fyrqo/src/router/href.ts'
import {
  buildPath,
  createMatcher,
  createPrefixMatcher,
  fileFor,
} from '../packages/fyrqo/src/router/match.ts'

export const patterns = [
  '/',
  '/about',
  '/blog',
  '/blog/[slug]',
  '/blog/new',
  '/docs/[...path]',
  '/docs/[...path]/edit',
  '/[[lang]]/pricing',
  '/users/[id]/posts/[post]',
  '/files/[name].txt',
  '/a.b/[x]',
  '/[org]/[repo]',
  '/[org]/settings',
  '/shop/[[category]]/[item]',
  '/catalog/[...path]',
  '/catalog',
  '/books/[[edition]]',
  '/books',
  '/record/[id]',
  '/names/[__proto__]/[toString]',
]

export const paths = [
  '/',
  '/about',
  '/about/',
  '/blog',
  '/blog/new',
  '/blog/hello-world',
  '/blog/caf%C3%A9',
  '/blog/a%2Fb',
  '/docs',
  '/docs/',
  '/docs/a/b/c',
  '/docs/a/',
  '/docs/a/b/edit',
  '/pricing',
  '/fr/pricing',
  '/users/1/posts/2',
  '/files/readme.txt',
  '/a.b/1',
  '/axb/1',
  '/fyrqo/fyrqo',
  '/fyrqo/settings',
  '/shop/shoes/red',
  '/shop/red',
  '/nope/nope/nope',
  '/catalog',
  '/catalog/',
  '/catalog/a/b',
  '/books',
  '/books/2',
  '/record/north%2Fsouth',
  '/blog/%E0%A4%A',
  '/names/a%20b/c',
]

export function cases() {
  const match = createMatcher(patterns.map((p) => ({ id: p, pattern: p })) as never)
  const matches = paths.map((path) => {
    try {
      const m = match(path)
      return {
        path,
        route: m ? (m.route as { pattern: string }).pattern : null,
        params: m ? m.params : null,
      }
    } catch {
      return { path, error: 'malformed' }
    }
  })
  const builds = [
    ['/blog/[slug]', { slug: 'a b' }],
    ['/docs/[...path]', { path: 'a/b c' }],
    ['/record/[id]', { id: 'north/south' }],
    ['/[[lang]]/pricing', { lang: 'x/y' }],
    ['/[[lang]]/pricing', {}],
    ['/[[lang]]/pricing', { lang: 'fr' }],
    ['/', {}],
  ].map(([pattern, params]) => ({
    pattern,
    params,
    path: buildPath(pattern as string, params as never),
  }))
  const prefixes = [
    ['/docs', '/docs'],
    ['/docs', '/docs/a'],
    ['/docs', '/docsx'],
    ['/[[lang]]/blog', '/fr/blog/x'],
    ['/[[lang]]/blog', '/blog'],
    ['/users/[id]', '/users/1/posts'],
  ].map(([pattern, path]) => ({
    pattern,
    path,
    inside: createPrefixMatcher(pattern as string)(path as string),
  }))
  const files = [
    '/',
    '/about',
    '/blog/a',
    '/ar/%D8%AD%D9%88%D9%84',
    '/%c3%bcber-uns/%F0%9F%98%80',
    '/a%20b/c%2B%2B%20%26%2050%25',
    '/a%2Fb%5Cc%3ad%2Ae%3Ff%22g%3Ch%3Ei%7Cj%23k',
    '/a%00b%1Fc%7Fd%C2%80e',
    '/a%2E/b%20/%2E%2E/c%2e.',
    '/a%3Ab/a%253Ab/a%25%33%41b/a%253%41b/100%25',
    '/a:b/c*d/v1./~me/100%/[a]',
    '/caf%E9/%C3%A9',
    '/%ED%A0%80/%C0%AF',
    '/feed.xml',
    '/r%C3%A9sum%C3%A9.txt',
    '/feed%20',
    '/x%5Ey%60%7Bz%7D%7C/a+b;c=d,@e$f&g!(h)',
  ].map((path) => {
    const file = fileFor(path, false)
    return { path, page: fileFor(path), file, address: builtAddress(`/${file}`) }
  })
  // `href`: buildPath plus the query string (URLSearchParams encoding) and the fragment.
  const searches: Record<string, unknown>[] = [
    {},
    { page: 2, q: 'a b' },
    { tag: ['x', 'y z'], empty: '', skip: null },
    { flag: true, n: 1.5, neg: -0, big: 1e21 },
    { 'k&=': 'v?#/+%', é: 'ü 😀' },
  ]
  const search = searches.map((s) => ({ search: s, query: searchString(s) }))
  const hrefs = [
    ['/blog/[slug]', { slug: 'a b' }, { search: { page: 2 }, hash: 'top' }],
    ['/about', {}, { hash: '#x' }],
    ['/docs/[...path]', { path: 'a/b' }, { search: { q: 'é' } }],
    ['/record/[id]', { id: 'north/south' }, {}],
    ['/[[lang]]/pricing', {}, {}],
  ].map(([pattern, params, options]) => ({
    pattern,
    params,
    options,
    href: href(pattern as never, params as never, options as never),
  }))
  return { patterns, matches, builds, prefixes, files, search, hrefs }
}

if (import.meta.main)
  writeFileSync(
    join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'routes.json'),
    `${JSON.stringify(cases(), null, 2)}\n`,
  )
