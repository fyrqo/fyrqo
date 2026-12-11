import type { Params, RouteDef } from './types.ts'

interface Compiled {
  route: RouteDef
  regex: RegExp
  keys: string[]
  score: number[]
  optional: Set<string>
}

/**
 * Converts a route pattern into a regex: `/blog/[slug]`, `/docs/[...rest]`, or an optional
 * segment, `/[[lang]]/about` (matches `/about` and `/fr/about`).
 */
export function compilePattern(pattern: string): {
  regex: RegExp
  keys: string[]
  score: number[]
} {
  const keys: string[] = []
  const score: number[] = []
  const segments = pattern.split('/').filter(Boolean)
  let source = '^'
  for (const seg of segments) {
    const rest = /^\[\.\.\.(\w+)\]$/.exec(seg)
    const optional = /^\[\[(\w+)\]\]$/.exec(seg)
    const param = /^\[(\w+)\]$/.exec(seg)
    if (rest) {
      keys.push(rest[1] as string)
      source += '(?:/(.*))?'
      score.push(1)
    } else if (optional) {
      keys.push(optional[1] as string)
      source += '(?:/([^/]+))?'
      score.push(1.5)
    } else if (param) {
      keys.push(param[1] as string)
      source += '/([^/]+)'
      score.push(2)
    } else {
      source += `/${seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
      score.push(3)
    }
  }
  source += '/?$'
  return { regex: new RegExp(source === '^/?$' ? '^/?$' : source), keys, score }
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0)
    if (d !== 0) return d
  }
  return b.length - a.length
}

export interface Match {
  route: RouteDef
  params: Params
}

/**
 * Builds a matcher that prefers static segments over params over rest params. It throws `URIError` for a param with
 * a malformed escape (`/blog/%E0`), which the handler answers with 400.
 */
export function createMatcher(routes: readonly RouteDef[]): (pathname: string) => Match | null {
  const compiled: Compiled[] = routes
    .map((route) => ({
      route,
      ...compilePattern(route.pattern),
      optional: new Set([...route.pattern.matchAll(/\[\[(\w+)\]\]/g)].map((m) => m[1] as string)),
    }))
    .sort((a, b) => compare(a.score, b.score))
  return (pathname) => {
    for (const c of compiled) {
      const m = c.regex.exec(pathname)
      if (!m) continue
      const params: Params = {}
      c.keys.forEach((key, i) => {
        const value = m[i + 1]
        // A missing optional segment is left out; a missing rest param is ''.
        if (value !== undefined || !c.optional.has(key))
          params[key] = decodeURIComponent(value ?? '')
      })
      return { route: c.route, params }
    }
    return null
  }
}

/** Fills a pattern with params: `/blog/[slug]` + `{ slug: 'a' }` → `/blog/a`. */
export function buildPath(pattern: string, params: Params): string {
  const path = pattern
    .replace(/\/\[\[(\w+)\]\]/g, (_m, key: string) => {
      const value = params[key]
      return value ? `/${encodeURIComponent(value)}` : ''
    })
    .replace(/\[(?:\.\.\.)?(\w+)\]/g, (_m, key: string) => {
      const value = params[key]
      if (value === undefined) throw new Error(`Missing param "${key}" for ${pattern}`)
      return value.split('/').map(encodeURIComponent).join('/')
    })
  // A loop, not `/\/+$/`: that rescans a run of `/` from each one, and a `[...rest]` value can hold a long run.
  let end = path.length
  while (end > 0 && path[end - 1] === '/') end--
  return path.slice(0, end) || '/'
}

/** Builds a test for "this pathname is inside the folder with this pattern". */
export function createPrefixMatcher(pattern: string): (pathname: string) => boolean {
  const { regex } = compilePattern(pattern)
  // `regex` ends in an optional slash (`\/?$`): end at a segment boundary instead.
  const prefix = new RegExp(regex.source.replace(/\\\/\?\$$/, '(?:/|$)'))
  return (pathname) => prefix.test(pathname)
}

/** The file a prerendered URL is written to: `/` → `index.html`, `/about` → `about.html`, `/feed.xml` → `feed.xml`. */
export function fileFor(path: string, isPage = true): string {
  if (path === '/') return 'index.html'
  const clean = path.replace(/^\//, '')
  return isPage ? `${clean}.html` : clean
}
