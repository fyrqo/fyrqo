import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hostPaths,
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
  test('a host regex matches what the rule matches', () => {
    for (const c of cases.filter((c) => !c.pattern.includes('*') || c.pattern === '/*')) {
      const re = new RegExp(pathRegex({ path: c.pattern, exact: c.exact ?? false }))
      expect(re.test(c.path === '' ? '/' : c.path), `${c.pattern} ${c.path}`).toBe(c.matches)
    }
  })
  test('`_headers` paths: a base and its splat; a `*` segment is a placeholder', () => {
    expect(hostPaths('/api')).toEqual(['/api', '/api/*'])
    expect(hostPaths('/docs/*')).toEqual(['/docs/*'])
    expect(hostPaths('/')).toEqual(['/*'])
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
  test('a pattern that reaches no route is reported', () => {
    expect(unmatched({ include: ['/api', '/apii'] }, ['/api/users', '/'])).toEqual(['/apii'])
  })
})
