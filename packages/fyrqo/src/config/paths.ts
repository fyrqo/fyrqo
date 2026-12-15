/**
 * The one path rule every option that names paths uses (route lists, `headers`, `rateLimit`, a store's `routes`), on
 * both runtimes (crates/fyrqo/src/paths.rs, the same cases in packages/fyrqo/test/spec/fixtures/paths.json).
 *
 * A pattern is a base: `/api` is `/api` and every path under it (`/api/users/1`), by whole segments, so never
 * `/apiary`. `/` and `/*` are every path. Elsewhere `*` is any one segment (`/users/*` is every path under `/users`,
 * not `/users` itself), and inside a segment any run of characters (`/feeds/*.xml`). `exact` matches the pattern's own
 * path alone.
 */

import { CHANNEL_PREFIX } from './defaults.ts'

/** `app.trailingSlash`: where `/about/` and `/about` lead. */
export type TrailingSlash = 'never' | 'always' | 'ignore'

/**
 * What `app.trailingSlash` makes of a request path, on both runtimes (crates/fyrqo/src/paths.rs, the same cases in
 * crates/fyrqo/tests/fixtures/trailing-slash.json): `{ redirect }`, the path to send a 308 to; `{ path }`, the
 * path routes see in its place (the one without the slash); or `null`, the path as it is. `always` leaves files
 * (`/feed.xml`, a dot in the last segment) and realtime channels (`/_fyrqo/ch/`) alone.
 */
export function trailingSlash(
  path: string,
  mode: TrailingSlash,
): { redirect: string } | { path: string } | null {
  if (path === '/') return null
  // A path, never a URL: `//evil.example/a/` must not become a protocol-relative `Location`, so leading slashes
  // (and backslashes) collapse to one.
  const bare = `/${path.replace(/^[/\\]+/, '').replace(/\/+$/, '')}`
  if (path.endsWith('/')) return mode === 'never' ? { redirect: bare } : { path: bare }
  if (mode !== 'always' || path.startsWith(CHANNEL_PREFIX) || /\.[^/]*$/.test(path)) return null
  return { redirect: `${bare}/` }
}

/**
 * The path route rules and versions match: `path` without the trailing slash `trailingSlash` takes off (or redirects
 * away from), so `/api/` and `/api` get the same rules (`canonical_path` in crates/fyrqo/src/paths.rs).
 */
export function canonicalPath(path: string, mode: TrailingSlash): string {
  const slash = trailingSlash(path, mode)
  if (slash && 'path' in slash) return slash.path
  return slash && path.endsWith('/') ? slash.redirect : path
}

/** A path in a rule: a base path, or `{ path, exact: true }` for that path alone. */
export type PathPattern = string | { path: string; exact?: boolean | undefined }

/** Which routes a deployment serves: `include` first (none: all), then `exclude`. */
export interface RouteLists {
  include?: readonly PathPattern[] | undefined
  exclude?: readonly PathPattern[] | undefined
}

/** A pattern without its trailing `/**`: a base covers what is under it already (`/api/**` is `/api`). */
const canonical = (path: string): string => {
  const out = path.replace(/(?:\/\*\*)+\/*$/, '')
  return out === '' ? '/' : out
}

/** A pattern's segments; `/*` is the root, so every path. */
const segments = (path: string): string[] =>
  path === '/*'
    ? []
    : canonical(path)
        .split('/')
        .filter((s) => s !== '')

/** A pattern segment as a regex: `**` any number of segments, else the segment with `*` any run but `/`. */
const segmentRegex = (s: string): string =>
  s === '**' ? '(?:/[^/]*)*' : `/${s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}`

/** Patterns as regexes, made once each: patterns come from the config, so there are as many as it has. */
const compiled = new Map<string, RegExp>()

/** True if `path` is the pattern's path or under it (see the module's comment); with `exact`, that path alone. */
export function pathMatches(pattern: string, path: string, exact = false): boolean {
  const key = (exact ? '=' : '') + pattern
  let re = compiled.get(key)
  if (!re) {
    // Segments: `*` alone or in a segment is any run of characters but `/`, `/**` any number of segments; then the
    // paths under it, or none. Kept small: the browser's store bundles it.
    const base = (pattern === '/*' ? '' : pattern.replace(/\/+$/, ''))
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\/\*\*(?=\/|$)|\*/g, (m) => (m === '*' ? '[^/]*' : '(?:/[^/]*)*'))
    re = new RegExp(`^${base}${exact ? '/?' : '(?:/.*)?'}$`)
    compiled.set(key, re)
  }
  return re.test(path)
}

/** One segment against one pattern segment, by the same rule. */
const segmentMatches = (want: string, got: string): boolean =>
  pathMatches(`/${want}`, `/${got}`, true)

/** A pattern's path and whether it is exact. */
export function patternOf(p: PathPattern): { path: string; exact: boolean } {
  return typeof p === 'string'
    ? { path: p, exact: false }
    : { path: p.path, exact: p.exact === true }
}

/** True if `path` matches one of `patterns`. */
export function matchesAny(patterns: readonly PathPattern[], path: string): boolean {
  return patterns.some((p) => {
    const { path: pattern, exact } = patternOf(p)
    return pathMatches(pattern, path, exact)
  })
}

/** True if the lists serve `path`: in `include` (when given), and not in `exclude`. */
export function served(lists: RouteLists | undefined, path: string): boolean {
  if (lists?.include && !matchesAny(lists.include, path)) return false
  return !(lists?.exclude && matchesAny(lists.exclude, path))
}

/** Both sets of lists, the build's and the deployment's: a path is served when both serve it. */
export function servedByAll(all: readonly (RouteLists | undefined)[], path: string): boolean {
  return all.every((lists) => served(lists, path))
}

/** Could one path match both patterns? */
export function overlap(a: PathPattern, b: PathPattern): boolean {
  const x = patternOf(a)
  const y = patternOf(b)
  const xs = segments(x.path)
  const ys = segments(y.path)
  // `**` stands for any number of segments: either could take the other's path.
  if (xs.includes('**') || ys.includes('**')) return true
  if ((x.exact && xs.length < ys.length) || (y.exact && ys.length < xs.length)) return false
  if (x.exact && y.exact && xs.length !== ys.length) return false
  const n = Math.min(xs.length, ys.length)
  for (let i = 0; i < n; i++) {
    const p = xs[i] ?? ''
    const q = ys[i] ?? ''
    if (p !== q && !p.includes('*') && !q.includes('*')) return false
  }
  return true
}

/** The pattern as a regular expression's source, anchored (`^…$`), for hosts that take routes as regexes. */
export function pathRegex(p: PathPattern): string {
  const { path, exact } = patternOf(p)
  const parts = segments(path)
  // A last `*` is the paths under the base: one or more segments, the rest of the path.
  const under = !exact && parts.at(-1) === '*'
  const body = (under ? parts.slice(0, -1) : parts).map(segmentRegex).join('')
  if (under) return `^${body}/.*$`
  if (exact) return `^${body || '/'}$`
  return body ? `^${body}(?:/.*)?$` : '^/.*$'
}

/**
 * The pattern in `_headers` syntax (Cloudflare, Netlify), whose `*` is any run of characters, `/` included, and whose
 * `:name` is one segment: a base is its own path and the splat under it; a `*` segment is a placeholder.
 */
export function hostPaths(p: PathPattern): string[] {
  const { path, exact } = patternOf(p)
  const parts = segments(path)
  // `**` inside: the path without it, and with a splat in its place (`*` takes any run of characters there).
  const deep = parts.indexOf('**')
  if (deep >= 0) {
    const without = [...parts.slice(0, deep), ...parts.slice(deep + 1)]
    const splat = [...parts.slice(0, deep), '\u0000', ...parts.slice(deep + 1)]
    const at = (xs: string[]): string[] =>
      hostPaths({ path: `/${xs.join('/')}`, exact }).map((h) => h.replace('/\u0000', '/*'))
    return [...new Set([...at(without), ...at(splat)])]
  }
  const under = !exact && parts.at(-1) === '*'
  let n = 0
  const base = `/${(under ? parts.slice(0, -1) : parts).map((s) => (s === '*' ? `:p${++n}` : s)).join('/')}`
  if (exact) return [base]
  if (under || base === '/') return [base === '/' ? '/*' : `${base}/*`]
  return [base, `${base}/*`]
}

/** The lists as one line: `include /api, /health; exclude /api/internal`. */
export function describeLists(lists: RouteLists): string {
  const show = (ps: readonly PathPattern[]): string =>
    ps
      .map((p) => {
        const { path, exact } = patternOf(p)
        return exact ? `${path} (exact)` : path
      })
      .join(', ')
  return [
    lists.include ? `include ${show(lists.include)}` : '',
    lists.exclude ? `exclude ${show(lists.exclude)}` : '',
  ]
    .filter(Boolean)
    .join('; ')
}

/** Deploy-time lists from a value: comma-separated base paths (`/api,/health`). */
export function listOf(value: string | undefined): PathPattern[] | undefined {
  const paths = value
    ?.split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  return paths?.length ? paths : undefined
}

/** A deployment's lists from its two variables, or none. */
export function deployLists(
  include: string | undefined,
  exclude: string | undefined,
): RouteLists | undefined {
  const i = listOf(include)
  const e = listOf(exclude)
  return i || e ? { ...(i ? { include: i } : {}), ...(e ? { exclude: e } : {}) } : undefined
}

/** A route pattern's segment: a literal, one param (`[id]`), or the rest of the path (`[...rest]`, `[[...rest]]`). */
type RouteSegment = { literal: string } | { param: true } | { rest: true }
const routeSegments = (pattern: string): RouteSegment[] =>
  segments(pattern).map((s) =>
    /^\[\[?\.\.\./.test(s) ? { rest: true } : /^\[.+\]$/.test(s) ? { param: true } : { literal: s },
  )

/** Could a path the route serves match this pattern segment? */
const mayMatch = (want: string, got: RouteSegment): boolean =>
  !('literal' in got) || segmentMatches(want, got.literal)

/** Does the pattern match every path this route serves? */
function covers(p: PathPattern, route: RouteSegment[]): boolean {
  const { path, exact } = patternOf(p)
  const want = segments(path)
  // `**` inside: whether it covers depends on the depth; never assumed.
  if (want.includes('**')) return false
  if (route.length < want.length || (exact && route.length !== want.length)) return false
  return want.every((w, i) => {
    const got = route[i]
    if (!got || 'rest' in got) return false
    return w === '*' || ('literal' in got && segmentMatches(w, got.literal))
  })
}

/** Could the pattern match some path this route serves? */
function reaches(p: PathPattern, route: RouteSegment[]): boolean {
  const { path, exact } = patternOf(p)
  const want = segments(path)
  // `**` inside: any depth, so it may reach the route; the request's path decides.
  if (want.includes('**')) return true
  const rest = route.findIndex((s) => 'rest' in s)
  if (rest >= 0)
    return want.slice(0, rest).every((w, i) => mayMatch(w, route[i] ?? { param: true }))
  // A route's paths have its length: a base reaches them when it is no longer, an exact pattern when it is as long.
  if (want.length > route.length || (exact && want.length !== route.length)) return false
  return want.every((w, i) => mayMatch(w, route[i] ?? { param: true }))
}

/**
 * Whether the build keeps a route (by its URL pattern, `/blog/[slug]`): `include` could reach one of its paths, and
 * `exclude` does not cover all of them. A route kept in part (`include: ['/blog/hello']`) is narrowed per request.
 */
export function routeKept(lists: RouteLists | undefined, pattern: string): boolean {
  const route = routeSegments(pattern)
  if (lists?.include && !lists.include.some((p) => reaches(p, route))) return false
  return !lists?.exclude?.some((p) => covers(p, route))
}

/** The lists' patterns that reach no route: most likely a typo, which would serve everything or nothing. */
export function unmatched(lists: RouteLists | undefined, patterns: readonly string[]): string[] {
  const routes = patterns.map(routeSegments)
  return [...(lists?.include ?? []), ...(lists?.exclude ?? [])]
    .filter((p) => !routes.some((r) => reaches(p, r)))
    .map((p) => patternOf(p).path)
}
