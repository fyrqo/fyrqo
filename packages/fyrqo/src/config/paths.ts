/**
 * The one path rule every option that names paths uses (route lists, `headers`, `rateLimit`, a store's `routes`), on
 * both runtimes (crates/fyrqo/src/paths.rs, the same cases in crates/fyrqo/tests/fixtures/paths.json).
 *
 * A pattern is a base: `/api` is `/api` and every path under it (`/api/users/1`), by whole segments, so never
 * `/apiary`. `/` and `/*` are every path. Elsewhere `*` is any one segment (`/users/*` is every path under `/users`,
 * not `/users` itself), and inside a segment any run of characters (`/feeds/*.xml`). `exact` matches the pattern's own
 * path alone. How a path is escaped makes no difference (`readable`): `/café` is what a browser asks for as
 * `/caf%C3%A9`.
 */

import { CHANNEL_PREFIX } from './defaults.ts'
import {
  type PathPattern,
  pathMatches,
  patternOf,
  type RouteLists,
  readable,
  served,
} from './selection.ts'

export {
  matchesAny,
  type PathPattern,
  pathExpression,
  pathMatches,
  patternOf,
  type RouteLists,
  readable,
  served,
} from './selection.ts'

/**
 * Whether a pattern of the config (`rules`, `headers`, `rateLimit`) covers a request: by the path asked for, or by the
 * path of the version that answers it (`versioned`: `/v2/users`, for `/users` with a version header). An endpoint
 * keeps the rules written for it, however a request names its version.
 */
export const pathCovers = (pattern: string, path: string, versioned?: string): boolean =>
  pathMatches(pattern, path) || (versioned !== undefined && pathMatches(pattern, versioned))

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
  if (path === '/' || (mode !== 'always' && !path.endsWith('/'))) return null
  // A path, never a URL: `//evil.example/a/` must not become a protocol-relative `Location`, so leading slashes
  // (and backslashes) collapse to one.
  const bare = `/${path.replace(/^[/\\]+/, '').replace(/\/+$/, '')}`
  if (path.endsWith('/')) return mode === 'never' ? { redirect: bare } : { path: bare }
  if (path.startsWith(CHANNEL_PREFIX) || /\.[^/]*$/.test(path)) return null
  return { redirect: `${bare}/` }
}

/**
 * A link to a page as it is answered without a redirect: with `always`, `/about?q=1` → `/about/?q=1`. `href` is
 * root-relative, or absolute for a language on a domain of its own (`slash_href` in crates/fyrqo/src/paths.rs).
 */
export function slashHref(href: string, mode?: TrailingSlash): string {
  if (mode !== 'always') return href
  const [, origin = '', path = '', rest = ''] =
    /^(https?:\/\/[^/?#]+)?([^?#]*)(.*)$/s.exec(href) ?? []
  const slash = trailingSlash(path || '/', mode)
  return slash && 'redirect' in slash ? origin + slash.redirect + rest : href
}

/** Normalize equivalent spellings without decoding reserved path separators or nested escapes. */
export function normalizedPath(path: string): string {
  if (!path.includes('%')) return path
  return path.replace(/%[0-9a-f]{2}/gi, (encoded) => {
    const c = String.fromCharCode(Number.parseInt(encoded.slice(1), 16))
    return /^[a-z0-9._~-]$/i.test(c) ? c : encoded.toUpperCase()
  })
}

/**
 * The path route rules and versions match: `path` without the trailing slash `trailingSlash` takes off (or redirects
 * away from), so `/api/` and `/api` get the same rules (`canonical_path` in crates/fyrqo/src/paths.rs).
 */
export function canonicalPath(path: string, mode: TrailingSlash): string {
  path = normalizedPath(path)
  const slash = trailingSlash(path, mode)
  if (slash && 'path' in slash) return slash.path
  return slash && path.endsWith('/') ? slash.redirect : path
}

/** Whether a name on the way begins with a dot. `/.well-known/` is for what everybody may ask for (RFC 8615). */
export const isHidden = (path: string): boolean =>
  path.replace(/^\/\.well-known\//, '/').includes('/.')

// What stays escaped in a file name: what Windows or a host refuses in one, `/` and `.` (another folder), and a `%`
// that would read as an escape itself.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it looks for
const ESCAPED = /[\0-\x1f"#*./:<>?\\|\x7f]|%(?=[\da-f]{2})/gi

const nameOf = (escapes: string): string =>
  decodeURIComponent(escapes).replace(
    ESCAPED,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  )

/**
 * The file a prerendered URL is written to: `/` → `index.html`, `/about` → `about.html`, `/feed.xml` → `feed.xml`.
 * A file server decodes the address before it looks for the file, so the name is the decoded one (`/%C3%BCber` →
 * `über.html`); only a character that can't be in a file name everywhere keeps its escape (`/a%3Ab` → `a%3Ab.html`).
 */
export function fileFor(path: string, isPage = true): string {
  if (path === '/') return 'index.html'
  const clean = path.replace(/^\//, '')
  const file = isPage ? `${clean}.html` : clean
  try {
    // An escape and the hex digits after it together: `%253A` must not turn into the `%3A` of another address.
    return file
      .replace(/%[\da-f]{2}(?:%[\da-f]{2}|[\da-f])*/gi, nameOf)
      .replace(/ (?=\/|$)/g, '%20')
  } catch {
    // Not UTF-8: no characters to name.
    return file
  }
}

/** What the app knows of a prerendered page, told to a server before it sends the page's file. */
export interface PageFile {
  /** The path routes, lists and header rules know the page by: without a locale or a translated segment. */
  path: string
  /** The reader's language, when its file is another one beside the page's (`about.es.html`). */
  locale?: string
  /** The request headers that language depends on (`Vary`). */
  vary?: readonly string[]
  /** One reader's answer, which no cache keeps: `i18n.neutralPaths` and `persistCountry` ask for it. */
  noStore?: boolean
}

/** The address a browser asks for a file by, from its path: escaped as the browser does it (`/é 1.pdf`, `/50%.pdf`). */
export const fileAddress = (file: string): string =>
  new URL(file.replace(/[^!-~]|[%?#\\]/gu, encodeURIComponent), 'http://localhost').pathname

/** The address the build named a file after (`fileFor` the other way round): `/a%3Ab` → `/a%3Ab`, `/über` → `/%C3%BCber`. */
export const builtAddress = (file: string): string =>
  fileAddress(file).replace(/%25(?=[\dA-F]{2})/g, '%')

/**
 * A path that is written with its letters, as a request has it: `/café` → `/caf%C3%A9`. Escapes that are there stay, and
 * so does one half of a character (a lone surrogate), for which there is no escape.
 */
export const escapedPath = (path: string): string =>
  path.replace(/[^!-~\ud800-\udfff]|#/gu, encodeURIComponent)

/**
 * A trailing `/**` covers descendants even with `exact`. Represent it as a base for the build
 * and host rules. Only the entire pattern `/*` is a root alias, never a `*` inside a path.
 */
function partsOf(p: PathPattern): { parts: string[]; exact: boolean } {
  const { path, exact } = patternOf(p)
  const parts = path === '/*' ? [] : readable(path).split('/')
  if (parts[0] === '') parts.shift()
  while (parts.at(-1) === '') parts.pop()
  const descendants = parts.at(-1) === '**'
  while (parts.at(-1) === '**') parts.pop()
  return { parts, exact: exact && !descendants }
}

/**
 * A pattern segment as a regex: `**` any number of segments, else the segment with `*` any run but `/`. A mark that
 * `encodeURIComponent` escapes counts in both spellings (`otherSpelling`).
 */
function segmentRegex(s: string): string {
  if (s === '**') return '(?:/[^/]+)*'
  if (s === '*') return '/[^/]+'
  const marks = s.replace(/[^\w%]/g, (mark) => {
    if (mark === '*') return '[^/]*'
    const plain = mark.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    const escaped = encodeURIComponent(mark)
    return escaped === mark ? plain : `(?:${plain}|${escaped})`
  })
  return `/${marks}`
}

/** Both sets of lists, the build's and the deployment's: a path is served when both serve it. */
export function servedByAll(all: readonly (RouteLists | undefined)[], path: string): boolean {
  return all.every((lists) => served(lists, path))
}

/** Could one path match both patterns? */
export function overlap(a: PathPattern, b: PathPattern): boolean {
  const x = partsOf(a)
  const y = partsOf(b)
  const xs = x.parts
  const ys = y.parts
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

/** Stands for a splat inside a path of `_headers`. */
const SPLAT = '\u0000'

/** The segments of a pattern as a browser sends them, for the hosts' own rules (as the router writes a folder's). */
const sent = (parts: readonly string[]): string[] =>
  parts.map((s) => (s === SPLAT ? s : s.replace(/[^!-~]|[?#]/gu, encodeURIComponent)))

/** The pattern as a regular expression's source, anchored (`^…$`), for hosts that take routes as regexes. */
export function pathRegex(p: PathPattern): string {
  const { parts: own, exact } = partsOf(p)
  const parts = sent(own)
  // A last `*` is the paths under the base: one or more segments, the rest of the path.
  const under = !exact && parts.at(-1) === '*'
  const body = (under ? parts.slice(0, -1) : parts).map(segmentRegex).join('')
  if (under) return `^${body}/.+$`
  if (exact) return `^${body || '/'}$`
  return body ? `^${body}(?:/.*)?$` : '^/.*$'
}

/**
 * The pattern in `_headers` syntax (Cloudflare, Netlify), whose `*` is any run of characters, `/` included, and whose
 * `:name` is one segment: a base is its own path and the splat under it; a `*` segment is a placeholder.
 */
export function hostPaths(p: PathPattern): string[] {
  const { parts: own, exact } = partsOf(p)
  const parts = sent(own)
  // `**` inside: the path without it, and with a splat in its place (`*` takes any run of characters there).
  const deep = parts.indexOf('**')
  if (deep >= 0) {
    const without = [...parts.slice(0, deep), ...parts.slice(deep + 1)]
    const splat = [...parts.slice(0, deep), SPLAT, ...parts.slice(deep + 1)]
    const at = (xs: string[]): string[] =>
      hostPaths({ path: `/${xs.join('/')}`, exact }).map((h) => h.replace(`/${SPLAT}`, '/*'))
    return [...new Set([...at(without), ...at(splat)])]
  }
  const under = !exact && parts.at(-1) === '*'
  let n = 0
  const base = `/${(under ? parts.slice(0, -1) : parts).map((s) => (s === '*' ? `:p${++n}` : s)).join('/')}`
  if (exact) return [base]
  if (under || base === '/') return [base === '/' ? '/*' : `${base}/*`]
  return [base, `${base}/*`]
}

/**
 * A path of `hostPaths` with the marks escaped that a browser leaves and `encodeURIComponent` does not; `undefined`: it
 * has none. Cloudflare sends `/c++` on to `/c%2B%2B`, and compares its rules with that.
 */
export function otherSpelling(path: string): string | undefined {
  const escaped = path.replace(/[^\w!'()*./:%~-]/g, encodeURIComponent)
  return escaped === path ? undefined : escaped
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

type RouteSegment = { literal: string } | 'param' | 'optional' | 'rest'
type Route = string | RouteSegment[]

/** Literal routes can use the request matcher directly. Keep the same parameter forms as the router. */
function routeSegments(pattern: string): Route {
  if (!pattern.includes('[')) return pattern
  return pattern
    .split('/')
    .filter(Boolean)
    .map((s): RouteSegment => {
      if (/^\[\.\.\.\w+\]$/.test(s)) return 'rest'
      if (/^\[\[\w+\]\]$/.test(s)) return 'optional'
      if (/^\[\w+\]$/.test(s)) return 'param'
      return { literal: s }
    })
}

/**
 * An include must reach a possible URL. An exclude can remove the module only if it covers
 * every URL. A partial match is resolved against the actual path on both servers.
 */
function matchesRoute(p: PathPattern, route: Route, mode: 'some' | 'all'): boolean {
  if (typeof route === 'string') {
    const { path, exact } = patternOf(p)
    return pathMatches(path, route, exact)
  }
  const { parts, exact } = partsOf(p)
  // Optional segments and ** can meet again at the same pair of positions. Bound the work
  // by the two pattern lengths instead of expanding all possible URLs.
  const memo = new Map<number, boolean>()
  function match(i: number, j: number): boolean {
    const key = i * (route.length + 1) + j
    const known = memo.get(key)
    if (known !== undefined) return known
    const result = compare(i, j)
    memo.set(key, result)
    return result
  }
  function compare(i: number, j: number): boolean {
    const want = parts[i]
    const got = route[j]
    if (want === undefined && !exact) return true
    if (want === '**') return match(i + 1, j) || (got !== undefined && match(i, j + 1))
    if (got === undefined) return want === undefined
    if (got === 'rest') {
      // A rest parameter can be empty or consume another segment. Only a base or ** can cover it.
      return mode === 'some' && (match(i, j + 1) || (want !== undefined && match(i + 1, j)))
    }
    const consumes =
      want !== undefined &&
      (want === '*' ||
        (typeof got === 'string'
          ? mode === 'some'
          : pathMatches(`/${want}`, `/${got.literal}`, true))) &&
      match(i + 1, j + 1)
    if (got !== 'optional') return consumes
    return mode === 'all' ? consumes && match(i, j + 1) : consumes || match(i, j + 1)
  }
  return match(0, 0)
}

/**
 * Whether the build keeps a route (by its URL pattern, `/blog/[slug]`): `include` could reach one of its paths, and
 * `exclude` does not cover all of them. A route kept in part (`include: ['/blog/hello']`) is narrowed per request.
 */
export function routeKept(lists: RouteLists | undefined, pattern: string): boolean {
  if (!lists) return true
  const route = routeSegments(pattern)
  if (lists.include && !lists.include.some((p) => matchesRoute(p, route, 'some'))) return false
  return !lists.exclude?.some((p) => matchesRoute(p, route, 'all'))
}

/** The lists' patterns that reach no route: most likely a typo, which would serve everything or nothing. */
export function unmatched(lists: RouteLists | undefined, patterns: readonly string[]): string[] {
  if (!lists) return []
  const routes = patterns.map(routeSegments)
  return [...(lists.include ?? []), ...(lists.exclude ?? [])]
    .filter((p) => !routes.some((r) => matchesRoute(p, r, 'some')))
    .map((p) => patternOf(p).path)
}
