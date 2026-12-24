import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  escapedPath,
  hostPaths,
  otherSpelling,
  pathMatches,
  pathRegex,
  routeKept,
  served,
  type TrailingSlash,
  trailingSlash,
  unmatched,
} from '../../src/config/paths.ts'

const cases: { pattern: string; path: string; exact?: boolean; matches: boolean }[] = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/paths.json'), 'utf8'),
)

/** Paths as browsers and others escape them. `included`: what an `include` list says, where it is not `matches`. */
const escaped: {
  pattern: string
  path: string
  exact?: boolean
  matches: boolean
  included?: boolean
}[] = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/encoded-paths.json'),
    'utf8',
  ),
)

const filters: { route: string; pattern: string; exact?: boolean; some: boolean; all: boolean }[] =
  JSON.parse(
    readFileSync(
      join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/route-filters.json'),
      'utf8',
    ),
  )

const slashes: {
  path: string
  mode: TrailingSlash
  out: { redirect: string } | { path: string } | null
}[] = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/trailing-slash.json'),
    'utf8',
  ),
)

test.each(slashes)(
  'trailingSlash $mode $path (the same cases in crates/fyrqo/src/paths.rs)',
  (c) => {
    expect(trailingSlash(c.path, c.mode)).toEqual(c.out)
  },
)

describe('one path rule for every option (crates/fyrqo/src/paths.rs takes the same cases)', () => {
  test.each(cases)('$pattern $path exact=$exact', (c) => {
    expect(pathMatches(c.pattern, c.path, c.exact)).toBe(c.matches)
  })
  test.each(cases)('build and host: $pattern $path exact=$exact', (c) => {
    const rule = { path: c.pattern, exact: c.exact ?? false }
    const include = { include: [rule] }
    expect(routeKept(include, c.path)).toBe(c.matches)
    expect(routeKept({ exclude: [rule] }, c.path)).toBe(!c.matches)
    expect(unmatched(include, [c.path])).toEqual(c.matches ? [] : [c.pattern])
    expect(new RegExp(pathRegex(rule)).test(c.path)).toBe(c.matches)
  })
  test.each(escaped)('escaped: $pattern $path exact=$exact', (c) => {
    const rule = { path: c.pattern, exact: c.exact ?? false }
    expect(pathMatches(c.pattern, c.path, c.exact)).toBe(c.matches)
    expect(served({ include: [rule] }, c.path)).toBe(c.included ?? c.matches)
    expect(served({ exclude: [rule] }, c.path)).toBe(!c.matches)
  })
  test('a folder with other letters: its routes, and the rules of the hosts', () => {
    for (const route of ['/caf%C3%A9/menu', '/caf%C3%A9/[dish]'])
      for (const written of ['/café/*', '/caf%C3%A9/*'])
        expect(routeKept({ exclude: [written] }, route)).toBe(false)
    expect(hostPaths('/café')).toEqual(['/caf%C3%A9', '/caf%C3%A9/*'])
    expect(hostPaths('/caf%C3%A9')).toEqual(['/caf%C3%A9', '/caf%C3%A9/*'])
    expect(hostPaths('/über uns/**/x')).toEqual([
      '/%C3%BCber%20uns/x',
      '/%C3%BCber%20uns/x/*',
      '/%C3%BCber%20uns/*/x',
      '/%C3%BCber%20uns/*/x/*',
    ])
    expect(new RegExp(pathRegex('/café')).test('/caf%C3%A9/menu')).toBe(true)
    expect(new RegExp(pathRegex('/100%')).test('/100%25')).toBe(true)
  })
  test('a mark that `encodeURIComponent` escapes: the rules of the hosts know both spellings', () => {
    expect(hostPaths({ path: '/tags/c++', exact: true }).map(otherSpelling)).toEqual([
      '/tags/c%2B%2B',
    ])
    expect(hostPaths('/@me/*/a=b').map(otherSpelling)).toEqual([
      '/%40me/:p1/a%3Db',
      '/%40me/:p1/a%3Db/*',
    ])
    expect(hostPaths('/café/*/(new)/**/x').map(otherSpelling)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    for (const name of ['c++', 'r&d', '@me', '$1', '[y]', 'a,b;c', 'a:b', "it's (new)!"]) {
      const rule = new RegExp(pathRegex({ path: `/tags/${name}`, exact: true }))
      const plain = new URL(`http://acme.test/tags/${name}`).pathname
      const escaped = `/tags/${encodeURIComponent(name)}`
      expect([plain, escaped, '/tags/cpp'].map((path) => rule.test(path))).toEqual([
        true,
        true,
        false,
      ])
    }
  })
  test('`_headers` paths: a base and its splat; a `*` segment is a placeholder', () => {
    expect(hostPaths('/api')).toEqual(['/api', '/api/*'])
    expect(hostPaths('/docs/*')).toEqual(['/docs/*'])
    expect(hostPaths('/')).toEqual(['/*'])
    expect(hostPaths({ path: '/api/**', exact: true })).toEqual(['/api', '/api/*'])
    expect(hostPaths('/users/*/posts')).toEqual(['/users/:p1/posts', '/users/:p1/posts/*'])
    expect(hostPaths({ path: '/about', exact: true })).toEqual(['/about'])
  })
})

describe('route lists', () => {
  test('include first (none: all), then exclude', () => {
    expect(served(undefined, '/x')).toBe(true)
    const lists = { include: ['/api', { path: '/', exact: true }], exclude: ['/api/internal'] }
    expect(served(lists, '/')).toBe(true)
    expect(served(lists, '/api/users')).toBe(true)
    expect(served(lists, '/api/internal/keys')).toBe(false)
    expect(served(lists, '/about')).toBe(false)
  })
  test('the build keeps a route a list could reach, and drops one exclude covers', () => {
    const include = { include: ['/blog/hello'] }
    expect(routeKept(include, '/blog/[slug]')).toBe(true)
    expect(routeKept(include, '/blog')).toBe(false)
    expect(routeKept(include, '/about')).toBe(false)
    expect(routeKept({ include: ['/docs'] }, '/[...rest]')).toBe(true)
    const exclude = { exclude: ['/admin', '/users/*'] }
    expect(routeKept(exclude, '/admin/[id]')).toBe(false)
    expect(routeKept(exclude, '/users/[id]')).toBe(false)
    expect(routeKept(exclude, '/users')).toBe(true)
    // Only some of the paths: kept, and narrowed per request.
    expect(routeKept({ exclude: ['/blog/draft'] }, '/blog/[slug]')).toBe(true)
    expect(routeKept({ exclude: [{ path: '/', exact: true }] }, '/')).toBe(false)
  })
  test.each(filters)('dynamic route $route with $pattern exact=$exact', (c) => {
    const rule = { path: c.pattern, exact: c.exact ?? false }
    const include = { include: [rule] }
    expect(routeKept(include, c.route)).toBe(c.some)
    expect(routeKept({ exclude: [rule] }, c.route)).toBe(!c.all)
    expect(unmatched(include, [c.route])).toEqual(c.some ? [] : [c.pattern])
  })

  test('a pattern that reaches no route is reported', () => {
    expect(unmatched({ include: ['/api', '/apii'] }, ['/api/users', '/'])).toEqual(['/apii'])
  })
})

test('a path that is written with its letters is escaped as a request has it, once', () => {
  expect(escapedPath('/café/el año/😀')).toBe('/caf%C3%A9/el%20a%C3%B1o/%F0%9F%98%80')
  expect(escapedPath('/caf%C3%A9/a%2Fb/(x)*')).toBe('/caf%C3%A9/a%2Fb/(x)*')
  expect(escapedPath('/tags/c#')).toBe('/tags/c%23')
  // One half of a character: no address, and no error for the page that names it.
  expect(escapedPath('/a\ud83d')).toBe('/a\ud83d')
})
