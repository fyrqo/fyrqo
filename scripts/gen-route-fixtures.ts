/**
 * Writes `crates/fyrqo/tests/fixtures/routes.json`: route patterns, paths, and what the TS
 * matcher returns for each. The Rust matcher must return the same (`cargo test`); the TS test
 * checks the file still matches the TS matcher.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
  const files = ['/', '/about', '/blog/a'].map((path) => ({ path, file: fileFor(path) }))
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
