import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type RouteLists, routeKept } from '#config/paths'
import { byPrecedence, isGroup, urlPattern } from './match.ts'

/** An error or not-found page file, with the layouts that wrap it. */
export interface BoundaryFile {
  file: string
  /** Layout files from the root down to the boundary's own folder. */
  layouts: string[]
}

/** Route files found on disk, before being imported into a server bundle. */
export interface RouteFile {
  id: string
  pattern: string
  page?: string
  endpoint?: string
  /** Layout files from the root down to this route. */
  layouts: string[]
  /** An endpoint alone: the layouts above it, which don't wrap it but whose `rules` and `docs` cover it. */
  ruleLayouts?: string[]
  /** Nearest `+error` at or above this route. */
  error?: BoundaryFile
  /** Nearest `+404` at or above this route. */
  notFound?: BoundaryFile
  /** Nearest `+loading` at or above this route. */
  loading?: string
}

/** A folder with the nearest boundaries at or above it: for the URLs in it that no route matches, and around its routes. */
export interface FallbackFile {
  /** Its path under the routes folder, as a route's `id` (`(shop)/cart`); `/` for the root. */
  id: string
  /** Its URL pattern, e.g. `/blog` or `/docs/[lang]`. */
  pattern: string
  /** The layouts around its nearest boundary, which a page in the boundary's folder has the rules of. */
  layouts: string[]
  error?: BoundaryFile
  notFound?: BoundaryFile
}

export interface ScanResult {
  routes: RouteFile[]
  /** Deepest folders first. */
  fallbacks: FallbackFile[]
  /** `+404.tsx` at the routes root, if present. */
  notFound?: string
  /** `+loading` files by the URL pattern of their folder, deepest first. */
  loading: { pattern: string; file: string }[]
  /** The routes `backend.routes` left out. */
  left?: RouteFile[]
}

/** A route file: its folder and its kind. */
export const ROUTE_FILE = /(^|\/)\+(page|layout|server|404|error|loading)\.(tsx|ts|jsx|js)$/

export { isGroup, urlPattern }

/** The `+` files of a routes folder, in a stable order: each with its folder (`''` is the root) and its kind. */
export function treeFiles(dir: string): { folder: string; kind: string; file: string }[] {
  if (!existsSync(dir)) return []
  return [...new Bun.Glob('**/+*.{tsx,ts,jsx,js}').scanSync({ cwd: dir })]
    .map((f) => f.split('\\').join('/'))
    .sort()
    .flatMap((f) => {
      const kind = ROUTE_FILE.exec(f)?.[2]
      return kind
        ? [{ folder: f.slice(0, Math.max(0, f.lastIndexOf('/'))), kind, file: join(dir, f) }]
        : []
    })
}

/** The layouts from the routes root down to `folder`, inclusive. `layouts` holds each folder's own. */
export function layoutChain(layouts: ReadonlyMap<string, string>, folder: string): string[] {
  const parts = folder ? folder.split('/') : []
  return [...parts.keys(), parts.length].flatMap(
    (i) => layouts.get(parts.slice(0, i).join('/')) ?? [],
  )
}

/** How routes are mounted. */
export interface ScanOptions {
  /**
   * `api.base`: every endpoint (`+server`) is served under this prefix, its folder unchanged (`/v1`: the endpoint
   * of `src/routes/users` answers `/v1/users`). A page in the same folder stays at the folder's URL.
   */
  apiBase?: string | undefined
  /** Generated endpoints, keyed by the folder a `+server.ts` of theirs would be in (`(app)/orgs/[orgId]/members`). */
  endpoints?: ReadonlyMap<string, string> | undefined
  /** `backend.routes`: the routes they leave out are not scanned (so neither bundled nor prerendered). */
  routes?: RouteLists | undefined
}

/** `api.base` as a path prefix: `v1/` → `/v1`; empty or `/` → none. */
export function basePrefix(base: string | undefined): string {
  const trimmed = (base ?? '').replace(/^\/+|\/+$/g, '')
  return trimmed ? `/${trimmed}` : ''
}

/** The URL pattern of an endpoint in `folder`: under `api.base`, which its page is not. */
export function endpointPattern(folder: string, apiBase: string | undefined): string {
  const base = basePrefix(apiBase)
  const pattern = urlPattern(folder)
  return base && pattern === '/' ? base : base + pattern
}

/** A folder's URL without the names of its parameters: two folders with the same one have the same URLs. */
export const urlShape = (folder: string): string => urlPattern(folder).replace(/\[\w+\]/g, '[]')

function addEndpoints(
  pages: Map<string, { page?: string; endpoint?: string }>,
  dirs: Set<string>,
  endpoints: ReadonlyMap<string, string>,
) {
  const seen = new Set<string>()
  for (const [dir, page] of pages) if (page.endpoint) seen.add(urlShape(dir))
  for (const [dir, endpoint] of endpoints) {
    const key = urlShape(dir)
    if (seen.has(key))
      throw new Error(
        `Conflicting endpoints for ${urlPattern(dir)}. Give one route ownership of all methods.`,
      )
    seen.add(key)
    dirs.add(dir)
    pages.set(dir, { ...pages.get(dir), endpoint })
  }
}

/** File routes use whole segment parameters. Reject routes the matcher could never distinguish. */
function checkPatterns(routes: readonly RouteFile[]): void {
  const seen = new Map<string, string>()
  for (const { pattern, id } of routes) {
    const keys = new Set<string>()
    const shape = pattern
      .split('/')
      .map((part) => {
        if (!/[[\]]/.test(part)) return part
        // A balanced bracket within a longer literal (e.g. [name].txt) is static in both matchers.
        if (
          (!part.startsWith('[') || !part.endsWith(']')) &&
          !/[[\]]/.test(part.replace(/\[\w+\]/g, ''))
        )
          return part
        const key = /^\[(?:\.\.\.)?(\w+)\]$/.exec(part)?.[1] ?? /^\[\[(\w+)\]\]$/.exec(part)?.[1]
        if (!key || keys.has(key))
          throw new Error(
            `Invalid route segment "${part}" in ${id}. Use [name], [[name]] or [...name] with distinct names.`,
          )
        keys.add(key)
        return part.replace(key, '')
      })
      .join('/')
    const other = seen.get(shape)
    if (other) throw new Error(`Conflicting routes ${other} and ${id} match the same URL pattern.`)
    seen.set(shape, id)
  }
}

/** Scans a routes directory using `+page`, `+layout`, `+server` and `+404` files. */
export async function scanRoutes(dir: string, options: ScanOptions = {}): Promise<ScanResult> {
  const layouts = new Map<string, string>()
  const errors = new Map<string, string>()
  const missing = new Map<string, string>()
  const loading = new Map<string, string>()
  const dirs = new Set<string>([''])
  const pages = new Map<string, { page?: string; endpoint?: string }>()
  for (const { folder, kind, file } of treeFiles(dir)) {
    dirs.add(folder)
    if (kind === 'layout') layouts.set(folder, file)
    else if (kind === 'error') errors.set(folder, file)
    else if (kind === 'loading') loading.set(folder, file)
    else if (kind === '404') missing.set(folder, file)
    else {
      const entry = pages.get(folder) ?? {}
      if (kind === 'page') entry.page = file
      else entry.endpoint = file
      pages.set(folder, entry)
    }
  }
  const notFound = missing.get('')
  if (options.endpoints?.size) addEndpoints(pages, dirs, options.endpoints)
  /** The nearest boundary file of one kind at or above `dir`. */
  const nearest = (files: Map<string, string>, dir: string): BoundaryFile | undefined => {
    const parts = dir ? dir.split('/') : []
    for (let i = parts.length; i >= 0; i--) {
      const at = parts.slice(0, i).join('/')
      const file = files.get(at)
      if (file) return { file, layouts: layoutChain(layouts, at) }
    }
    return undefined
  }
  const withBoundaries = <T extends object>(target: T, dir: string): T => {
    const error = nearest(errors, dir)
    const notFound = nearest(missing, dir)
    if (error) Object.assign(target, { error })
    if (notFound) Object.assign(target, { notFound })
    return target
  }
  const routes: RouteFile[] = []
  for (const [routeDir, both] of pages) {
    const pattern = urlPattern(routeDir)
    // With `api.base`, a folder's endpoint moves under it and its page stays: two routes.
    const mounted = both.endpoint ? endpointPattern(routeDir, options.apiBase) : pattern
    const split = mounted !== pattern && both.page !== undefined
    const entries: [string, { page?: string; endpoint?: string }][] = []
    if (split && both.page !== undefined && both.endpoint !== undefined)
      entries.push([pattern, { page: both.page }], [mounted, { endpoint: both.endpoint }])
    else entries.push([mounted, both])
    for (const [at, entry] of entries) {
      const chain = layoutChain(layouts, routeDir)
      const route: RouteFile = {
        id: routeDir || '/',
        pattern: at,
        ...entry,
        layouts: entry.page ? chain : [],
        ...(!entry.page && chain.length > 0 ? { ruleLayouts: chain } : {}),
      }
      const nearestLoading = nearest(loading, routeDir)
      if (nearestLoading && entry.page) route.loading = nearestLoading.file
      routes.push(withBoundaries(route, routeDir))
    }
  }
  // Deepest URL first (groups don't count), then the one the router would try first: `admin` before `[org]`.
  const depth = (pattern: string): number => pattern.split('/').filter(Boolean).length
  const nearestFirst = (a: { pattern: string }, b: { pattern: string }): number =>
    depth(b.pattern) - depth(a.pattern) ||
    byPrecedence(a.pattern, b.pattern) ||
    a.pattern.localeCompare(b.pattern)
  const fallbacks = [...dirs]
    .map((dir): FallbackFile => {
      const both = withBoundaries<Pick<FallbackFile, 'error' | 'notFound'>>({}, dir)
      const [error, missing] = [both.error?.layouts ?? [], both.notFound?.layouts ?? []]
      const layouts = missing.length > error.length ? missing : error
      return { id: dir || '/', pattern: urlPattern(dir), layouts, ...both }
    })
    .filter((f) => f.error || f.notFound)
    .sort(nearestFirst)
  const loadingFiles = [...loading]
    .map(([dir, file]) => ({ pattern: urlPattern(dir), file }))
    .sort(nearestFirst)
  const kept = options.routes ? routes.filter((r) => routeKept(options.routes, r.pattern)) : routes
  checkPatterns(kept)
  // A route list with no HTML page answers every error as JSON. Never pull an excluded page's
  // boundary or loading component (and all its imports) back into that API build.
  const withoutPages = !kept.some((r) => r.page)
  const apiOnly = options.routes && withoutPages
  const selected = apiOnly ? kept.map(({ error: _e, notFound: _n, ...route }) => route) : kept
  const result: ScanResult = {
    routes: selected,
    fallbacks: apiOnly ? [] : fallbacks,
    loading: withoutPages ? [] : loadingFiles,
  }
  if (kept.length !== routes.length) result.left = routes.filter((r) => !kept.includes(r))
  if (notFound && !apiOnly) result.notFound = notFound
  return result
}

/** Relative import specifier from `fromDir` to `file`, always starting with `./` or `../`. */
export function importPath(fromDir: string, file: string): string {
  const rel = relative(fromDir, file).split('\\').join('/')
  return rel.startsWith('.') ? rel : `./${rel}`
}
export {
  channelChecks,
  layoutId,
  mergedRouteTypes,
  type PatternParam,
  patternParams,
  type RouteTypesOptions,
  routesRs,
  routeTypes,
  rustRouteName,
  serviceEndpoints,
} from './typegen.ts'

/**
 * The URL prefixes that hold endpoints only (no page): an API's, wherever its folder is (`/api`, `/v1`). Links
 * never localize them (RFC 0019 §1): nothing in Fyrqo assumes `/api`.
 */
export function endpointPrefixes(
  routes: readonly { pattern: string; page?: unknown; endpoint?: unknown }[],
): string[] {
  const pages = new Set<string>()
  const endpoints = new Set<string>()
  for (const r of routes) {
    const first = r.pattern.split('/')[1] ?? ''
    // The root, or a dynamic first segment (`/[slug]`), can't be a prefix: it would match every path.
    if (first === '' || first.startsWith('[')) continue
    if (r.page) pages.add(first)
    else if (r.endpoint) endpoints.add(first)
  }
  return [...endpoints]
    .filter((s) => !pages.has(s))
    .map((s) => `/${s}`)
    .sort()
}
