import { setField } from '#config/field'
import type { Params, RouteDef } from './types.ts'

export { fileFor } from '#config/paths'

// Static folder names are URL path components. Keep existing URL escapes and path punctuation.
const staticPath = (s: string): string => s.replace(/[^!-~]|[?#]/gu, encodeURIComponent)

/** Whether a folder name is a route group (`(app)`). */
export const isGroup = (name: string): boolean => /^\(.*\)$/.test(name)

/** A route folder's URL pattern: route groups (`(app)`) add nothing to the URL. */
export const urlPattern = (dir: string): string =>
  `/${(dir ? dir.split('/') : [])
    .filter((p) => !isGroup(p))
    .map(staticPath)
    .join('/')}`

/** The names of a pattern's optional segments. */
const optionalKeys = (pattern: string): Set<string> =>
  new Set([...pattern.matchAll(/\[\[(\w+)\]\]/g)].map((m) => m[1] as string))

interface Compiled {
  route: RouteDef
  regex: RegExp
  keys: string[]
  score: number[]
  /** For each key, its segment's index in `score`. */
  slots: number[]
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
  slots: number[]
} {
  const keys: string[] = []
  const score: number[] = []
  const slots: number[] = []
  const segments = pattern.split('/').filter(Boolean)
  let source = '^'
  for (const seg of segments) {
    const rest = /^\[\.\.\.(\w+)\]$/.exec(seg)
    const optional = /^\[\[(\w+)\]\]$/.exec(seg)
    const param = /^\[(\w+)\]$/.exec(seg)
    if (rest || optional || param) slots.push(score.length)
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
      source += `/${staticPath(seg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
      score.push(3)
    }
  }
  source += '/?$'
  return { regex: new RegExp(source === '^/?$' ? '^/?$' : source), keys, score, slots }
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0)
    if (d !== 0) return d
  }
  return b.length - a.length
}

/** Sorts two patterns as the router tries them: a static segment before a param, a param before a rest param. */
export const byPrecedence = (a: string, b: string): number =>
  compare(compilePattern(a).score, compilePattern(b).score)

export interface Match {
  route: RouteDef
  params: Params
}

/** The decoded params of a match. */
function paramsOf(c: Pick<Compiled, 'keys' | 'optional'>, m: RegExpExecArray): Params {
  const params: Params = {}
  c.keys.forEach((key, i) => {
    const value = m[i + 1]
    // A missing optional segment is left out; a missing rest param is ''.
    if (value !== undefined || !c.optional.has(key))
      setField(params, key, decodeURIComponent(value ?? ''))
  })
  return params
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
      optional: optionalKeys(route.pattern),
    }))
    .sort((a, b) => compare(a.score, b.score))
  const result = (c: Compiled, m: RegExpExecArray): Match => ({
    route: c.route,
    params: paramsOf(c, m),
  })
  // The first that has this very address and no param: most requests are for one, and no pattern goes before it.
  const plain = new Map<string, RouteDef>()
  for (const c of compiled) {
    const address = staticPath(c.route.pattern)
    if (c.keys.length === 0 && c.regex.test(address) && !plain.has(address))
      plain.set(address, c.route)
  }
  return (pathname) => {
    const route = plain.get(pathname)
    if (route) return { route, params: {} }
    for (const [at, c] of compiled.entries()) {
      const m = c.regex.exec(pathname)
      if (!m) continue
      // An optional or rest segment that matched nothing: the route without it (`/catalog` for
      // `/catalog/[...path]`) is an exact match for this URL, and wins when it exists.
      const empty = new Set(c.slots.filter((_, i) => !m[i + 1]))
      if (empty.size) {
        const exact = c.score.filter((_, i) => !empty.has(i))
        for (const d of compiled.slice(at + 1)) {
          if (compare(d.score, exact) !== 0) continue
          const n = d.regex.exec(pathname)
          if (n && d.slots.every((_, i) => n[i + 1])) return result(d, n)
        }
      }
      return result(c, m)
    }
    return null
  }
}

/** Fills a pattern with params: `/blog/[slug]` + `{ slug: 'a' }` → `/blog/a`; `/docs/[...path]` + `{ path: 'a/b' }` → `/docs/a/b`. */
export function buildPath(pattern: string, params: Params): string {
  const path = staticPath(pattern)
    .replace(/\/\[\[(\w+)\]\]/g, (_m, key: string) => {
      const value = params[key]
      return value ? `/${encodeURIComponent(value)}` : ''
    })
    .replace(/\[(\.\.\.)?(\w+)\]/g, (_m, rest: string | undefined, key: string) => {
      const value = params[key]
      if (value === undefined) throw new Error(`Missing param "${key}" for ${pattern}`)
      // `[id]` is one segment, so its slashes are data (`%2F`); `[...rest]` keeps its separators.
      return rest ? value.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(value)
    })
  // A loop, not `/\/+$/`: that rescans a run of `/` from each one, and a `[...rest]` value can hold a long run.
  let end = path.length
  while (end > 0 && path[end - 1] === '/') end--
  return path.slice(0, end) || '/'
}

/** The regex of what is inside a folder: a pattern's ends in an optional slash (`\/?$`), this at a segment boundary. */
const insideFolder = (regex: RegExp): RegExp =>
  new RegExp(regex.source.replace(/\\\/\?\$$/, '(?:/|$)'))

/** The regex of the pathnames inside the folder with this pattern. */
export const folderRegex = (pattern: string): RegExp => insideFolder(compilePattern(pattern).regex)

/** A `+loading` page as the build writes it for the client router. */
export interface LoadingPage {
  /** The source of the regex of the paths it is for. */
  test: string
  html: string
  /** What it says in the languages where that is something else. */
  in?: Record<string, string>
}

/** Builds a test for "this pathname is inside the folder with this pattern". */
export function createPrefixMatcher(pattern: string): (pathname: string) => boolean {
  const prefix = folderRegex(pattern)
  return (pathname) => prefix.test(pathname)
}

/** The params of the folder with a pattern. */
export interface FolderParams {
  /** At a pathname inside it. `null` for one that is not, or that has a malformed escape in one of them. */
  at: (pathname: string) => Params | null
  /** Out of those of a route in it. */
  of: (params: Params) => Params
}

/** Reads the params of the folder with this pattern. */
export function folderParams(pattern: string): FolderParams {
  const { regex, keys } = compilePattern(pattern)
  const prefix = insideFolder(regex)
  const optional = optionalKeys(pattern)
  return {
    at: (pathname) => {
      const m = prefix.exec(pathname)
      if (!m) return null
      try {
        return paramsOf({ keys, optional }, m)
      } catch {
        return null
      }
    },
    of: (params) =>
      Object.fromEntries(Object.entries(params).filter(([key]) => keys.includes(key))),
  }
}
