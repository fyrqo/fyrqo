import { describe, expect, test } from 'bun:test'
import type { RouteDef } from '#router'
import {
  buildRules,
  fileRoute,
  layoutSource,
  mergeRules,
  moduleRules,
  parseRules,
  pathRules,
  routeLevels,
  routeTargets,
} from '#router/rules'

/** `/admin/users`: under the `admin` layout, a page and an endpoint with GET and POST. */
const route = (over: Partial<RouteDef> = {}): RouteDef => ({
  id: 'admin/users',
  pattern: '/admin/users',
  layouts: [{ default: () => null, rules: { cache: 'private', timeout: 1000, bodyLimit: 10 } }],
  layoutIds: ['admin/+layout'],
  page: { default: () => null, rules: { cache: 'no-cache' } },
  endpoint: {
    rules: { timeout: '2s' },
    GET: () => new Response(),
    POST: Object.assign(() => new Response(), { openapi: { rules: { bodyLimit: null } } }),
  },
  ...over,
})

describe('precedence', () => {
  test('config paths, then layouts outside in, then the route, then the method', () => {
    const paths = pathRules({ '/**': { cache: 'public, max-age=60', bodyLimit: 5 } })
    const page = buildRules(route(), 'page', paths)
    expect(page.cache).toBe('no-cache')
    expect(page.from.cache).toBe('admin/users')
    expect(page.timeout).toBe(1000)
    expect(page.from.timeout).toBe('admin/+layout')
    expect(page.bodyLimit).toBe(10)
    const get = buildRules(route(), 'GET', paths)
    expect(get.timeout).toBe(2000)
    expect(get.from.timeout).toBe('admin/users')
    expect(get.cache).toBe('private')
    expect(get.from.cache).toBe('admin/+layout')
  })

  test('null turns a key off at any level', () => {
    const post = buildRules(route(), 'POST', pathRules({ '/**': { bodyLimit: 5 } }))
    expect(post.bodyLimit).toBeUndefined()
    expect(post.off).toEqual(['bodyLimit'])
    expect(post.from.bodyLimit).toBe('admin/users POST')
    // A later level sets it again: on.
    const again = mergeRules([
      { from: 'a', rules: { timeout: null } },
      { from: 'b', rules: { timeout: 5 } },
    ])
    expect(again.timeout).toBe(5)
    expect(again.off).toEqual([])
  })

  test('headers merge by name; null removes one, headers: null drops the outer levels', () => {
    const merged = mergeRules([
      { from: 'layout', rules: { headers: { 'X-A': '1', 'X-B': '1' } } },
      { from: 'route', rules: { headers: { 'x-b': '2', 'X-C': null } } },
    ])
    expect(merged.headers).toEqual({ set: { 'X-A': '1', 'x-b': '2' }, remove: ['X-C'] })
    const dropped = mergeRules([
      { from: 'layout', rules: { headers: { 'X-A': '1' } } },
      { from: 'route', rules: { headers: null } },
    ])
    expect(dropped.headers).toBeUndefined()
    expect(dropped.off).toEqual(['headers'])
  })

  test('a path rule applies where its pattern matches the route', () => {
    const paths = pathRules({ '/api/**': { timeout: 1 }, '/admin': { timeout: 2 } })
    expect(buildRules(route({ layouts: [], layoutIds: [] }), 'page', paths).timeout).toBe(2)
    expect(buildRules({ ...route(), pattern: '/api/x', layouts: [] }, 'page', paths).timeout).toBe(
      1,
    )
  })
})

describe('the shorthands', () => {
  test('export const cache, rateLimit, revalidate and prerender are rules; rules wins at the same level', () => {
    expect(
      moduleRules({
        cache: false,
        rateLimit: { limit: 1, window: 60 },
        revalidate: 60,
        prerender: true,
        rules: { cache: 'private' },
      }),
    ).toEqual({
      cache: 'private',
      rateLimit: { limit: 1, window: 60 },
      revalidate: 60,
      prerender: true,
    })
    const levels = routeLevels(
      { id: 'blog', layouts: [], page: { cache: { public: true, maxAge: 60 }, revalidate: 30 } },
      'page',
    )
    const rules = mergeRules(levels)
    expect(rules.cache).toBe('public, max-age=60')
    expect(rules.revalidate).toEqual({ after: 30, tags: [] })
  })

  test('a rate limit is named where it is set: its count and its policy', () => {
    const rules = buildRules(
      route({
        layouts: [{ default: () => null, rules: { rateLimit: { limit: 5, window: 60 } } }],
      }),
      'GET',
      [],
    )
    expect(rules.rateLimit).toEqual({ name: 'admin/+layout', rule: { limit: 5, window: 60 } })
  })
})

describe('parseRules', () => {
  test("a plugin's key (RFC 0031) is kept as written; with the listed plugins, only theirs", () => {
    // Typed as the built-in keys alone: no plugin is installed for the framework's own types.
    const kept: unknown = parseRules({ tenant: { required: true }, audit: null }, 'x')
    expect(kept).toEqual({ tenant: { required: true }, audit: null })
    const listed: unknown = parseRules({ tenant: 1 }, 'x', ['tenant'])
    expect(listed).toEqual({ tenant: 1 })
    expect(() => parseRules({ tenat: 1 }, 'x', ['tenant'])).toThrow(
      '`rules.tenat` is not a rule (cache, rateLimit, headers, cors, bodyLimit, timeout, revalidate, prerender, tenant)',
    )
  })

  test('unknown keys and wrong values are errors that say where', () => {
    expect(() => parseRules({ cach: 1 }, 'src/x.ts', [])).toThrow('`rules.cach` is not a rule')
    expect(() => parseRules({ 'no-name': 1 }, 'src/x.ts')).toThrow('`rules.no-name` is not a rule')
    expect(() => parseRules({ bodyLimit: 'big' }, 'src/x.ts')).toThrow(
      '`rules.bodyLimit` is a number',
    )
    expect(() => parseRules({ rateLimit: { limit: 1 } }, 'src/x.ts')).toThrow('rules.rateLimit')
    expect(parseRules({ cors: false, timeout: '30s', headers: { 'X-A': null } }, 'x')).toEqual({
      cors: false,
      timeout: '30s',
      headers: { 'X-A': null },
    })
    // As an answer has it, or not at all.
    expect(parseRules({ headers: { 'X-A': '\n  Zürich\n' } }, 'x').headers).toEqual({
      'X-A': 'Zürich',
    })
    for (const headers of [{ 'X-A': 'a\nb' }, { 'X-A': '日本' }, { 'X A': 'a' }, { 'X-A': 1 }])
      expect(() => parseRules({ headers }, 'src/x.ts')).toThrow('`rules.headers` is header values')
  })

  test('the config resolves its paths in order', () => {
    const paths = pathRules({
      '/**': { cache: false },
      '/api/**': { timeout: '1s', headers: { a: '1' } },
    })
    expect(paths.map((p) => p.path)).toEqual(['/**', '/api/**'])
    expect(paths[0]?.rules.cache).toBe('no-store')
    expect(paths[1]?.rules.timeout).toBe(1000)
    // Headers by path go into the header rules (`headers` in the config), not here.
    expect(paths[1]?.rules.headers).toBeUndefined()
  })
})

describe('routes from their files', () => {
  test('layoutSource names a layout by its file under the routes folder', () => {
    expect(layoutSource('/app/src/routes', '/app/src/routes/admin/+layout.tsx')).toBe(
      'admin/+layout',
    )
    expect(layoutSource('C:\\app\\routes\\', 'C:\\app\\routes\\+layout.tsx')).toBe('+layout')
  })

  test('fileRoute and routeTargets: the page, then each method the endpoint has', () => {
    const { route: r, method } = fileRoute(
      {
        id: 'api',
        pattern: '/api',
        layouts: ['/r/+layout.tsx'],
        page: '/r/api/+page.tsx',
        endpoint: '/r/api/+server.ts',
      },
      '/r',
      (file) =>
        file.endsWith('+layout.tsx')
          ? { exports: { rules: { timeout: 5 } }, methods: {} }
          : file.endsWith('+server.ts')
            ? { exports: { cache: false }, methods: { GET: undefined, POST: { bodyLimit: 1 } } }
            : { exports: {}, methods: {} },
    )
    expect(routeTargets(r)).toEqual(['page', 'GET', 'POST'])
    expect(buildRules(r, 'POST', [], method)).toMatchObject({
      timeout: 5,
      cache: 'no-store',
      bodyLimit: 1,
      from: { timeout: '+layout', cache: 'api', bodyLimit: 'api POST' },
    })
  })
})
