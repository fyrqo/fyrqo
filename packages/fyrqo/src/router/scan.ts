import { join, relative } from 'node:path'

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
  /** Nearest `+error` at or above this route. */
  error?: BoundaryFile
  /** Nearest `+404` at or above this route. */
  notFound?: BoundaryFile
  /** Nearest `+loading` at or above this route. */
  loading?: string
}

/** Boundaries for URLs that match no route, by the deepest folder they fall under. */
export interface FallbackFile {
  /** URL pattern of the folder, e.g. `/blog` or `/docs/[lang]`. */
  pattern: string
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
}

const FILE = /(^|\/)\+(page|layout|server|404|error|loading)\.(tsx|ts|jsx|js)$/
/** A route folder's URL pattern: route groups (`(app)`) add nothing to the URL. */
export const urlPattern = (dir: string): string =>
  `/${(dir ? dir.split('/') : []).filter((p) => !/^\(.*\)$/.test(p)).join('/')}`

/** Scans a routes directory using `+page`, `+layout`, `+server` and `+404` files. */
export async function scanRoutes(dir: string): Promise<ScanResult> {
  const files: string[] = []
  for await (const f of new Bun.Glob('**/+*.{tsx,ts,jsx,js}').scan({ cwd: dir })) {
    if (FILE.test(f)) files.push(f.split('\\').join('/'))
  }
  files.sort()
  const layouts = new Map<string, string>()
  const errors = new Map<string, string>()
  const missing = new Map<string, string>()
  const loading = new Map<string, string>()
  const dirs = new Set<string>([''])
  const pages = new Map<string, { page?: string; endpoint?: string }>()
  let notFound: string | undefined
  for (const f of files) {
    const m = FILE.exec(f) as RegExpExecArray
    const kind = m[2]
    const routeDir = f.slice(0, f.lastIndexOf('/') + 1).replace(/\/$/, '')
    const abs = join(dir, f)
    dirs.add(routeDir)
    if (kind === 'layout') layouts.set(routeDir, abs)
    else if (kind === 'error') errors.set(routeDir, abs)
    else if (kind === 'loading') loading.set(routeDir, abs)
    else if (kind === '404') {
      missing.set(routeDir, abs)
      if (routeDir === '') notFound = abs
    } else {
      const entry = pages.get(routeDir) ?? {}
      if (kind === 'page') entry.page = abs
      else entry.endpoint = abs
      pages.set(routeDir, entry)
    }
  }
  /** Layouts from the root down to `dir`, inclusive. */
  const layoutChain = (dir: string): string[] => {
    const parts = dir ? dir.split('/') : []
    const chain: string[] = []
    for (let i = 0; i <= parts.length; i++) {
      const layout = layouts.get(parts.slice(0, i).join('/'))
      if (layout) chain.push(layout)
    }
    return chain
  }
  /** The nearest boundary file of one kind at or above `dir`. */
  const nearest = (files: Map<string, string>, dir: string): BoundaryFile | undefined => {
    const parts = dir ? dir.split('/') : []
    for (let i = parts.length; i >= 0; i--) {
      const at = parts.slice(0, i).join('/')
      const file = files.get(at)
      if (file) return { file, layouts: layoutChain(at) }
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
  for (const [routeDir, entry] of pages) {
    const route: RouteFile = {
      id: routeDir || '/',
      pattern: urlPattern(routeDir),
      ...entry,
      layouts: entry.page ? layoutChain(routeDir) : [],
    }
    const nearestLoading = nearest(loading, routeDir)
    if (nearestLoading && entry.page) route.loading = nearestLoading.file
    routes.push(withBoundaries(route, routeDir))
  }
  // Deepest URL first (groups don't count), so the most specific folder wins.
  const depth = (pattern: string): number => pattern.split('/').filter(Boolean).length
  const fallbacks = [...dirs]
    .map((dir) => withBoundaries<FallbackFile>({ pattern: urlPattern(dir) }, dir))
    .filter((f) => f.error || f.notFound)
    .sort((a, b) => depth(b.pattern) - depth(a.pattern) || a.pattern.localeCompare(b.pattern))
  const loadingFiles = [...loading]
    .map(([dir, file]) => ({ pattern: urlPattern(dir), file }))
    .sort((a, b) => depth(b.pattern) - depth(a.pattern) || a.pattern.localeCompare(b.pattern))
  const result: ScanResult = { routes, fallbacks, loading: loadingFiles }
  if (notFound) result.notFound = notFound
  return result
}

/** Relative import specifier from `fromDir` to `file`, always starting with `./` or `../`. */
export function importPath(fromDir: string, file: string): string {
  const rel = relative(fromDir, file).split('\\').join('/')
  return rel.startsWith('.') ? rel : `./${rel}`
}
export {
  layoutId,
  type PatternParam,
  patternParams,
  type RouteTypesOptions,
  routesRs,
  routeTypes,
  rustRouteName,
} from './typegen.ts'
