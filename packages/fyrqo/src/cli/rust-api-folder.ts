/**
 * The folder of `src/routes` an `#[fyrqo::api]` endpoint belongs to: the deepest one whose URL begins the endpoint's,
 * where a `+server.ts` for it would be. The folder's layouts cover the endpoint, and it names the parameters both paths
 * have, so a guard reads `ctx.params` as it does for the pages of that folder.
 *
 * A layout that says something about endpoints is never left out in silence. Another folder can match the URL too, and
 * have a layout that does not cover the endpoint. With a guard or a `before` hook in it, the build stops. With only
 * `rules`, `after` or `docs`, it warns.
 */
import { join, relative } from 'node:path'
import { routeKept } from '#config/paths'
import {
  basePrefix,
  endpointPattern,
  isGroup,
  layoutChain,
  treeFiles,
  urlShape,
} from '#router/scan'
import type { ResolvedConfig } from './config.ts'
import { mayExport, syntaxError } from './module-exports.ts'

/** What in a layout can refuse a request. */
const CHECKS = ['guard', 'before']
/** What a layout says about endpoints. One with none of these only renders pages. */
const FOR_ENDPOINTS = [...CHECKS, 'rules', 'after', 'docs']
/** The route group the messages suggest for endpoints that no other folder's layouts are for. */
const OWN_GROUP = '(api)'
/** How many endpoints a warning lists by name. */
const LISTED = 5

const isParam = (name: string): boolean => /^\[\w+\]$/.test(name)
const isRest = (name: string): boolean => /^\[\.\.\.\w+\]$/.test(name)
/** A `[[name]]` or `[...name]` folder: it matches URLs, but no Rust path can be in it. */
const isOpen = (name: string): boolean => isRest(name) || /^\[\[\w+\]\]$/.test(name)
const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean)
/** How many segments the last group a path names takes it to: up to there the path is the folder itself. */
const namedUpTo = (segments: readonly string[]): number =>
  segments.map(isGroup).lastIndexOf(true) + 1

/** The names of the `[name]` segments of a path, in order. */
export const paramNames = (path: string): string[] =>
  segmentsOf(path)
    .filter(isParam)
    .map((s) => s.slice(1, -1))

/** The first name that is there twice. */
const repeated = (names: readonly string[]): string | undefined =>
  names.find((name, i) => names.indexOf(name) < i)

/** The names of the folders in each folder of `src/routes` (`''` is the root). */
type Tree = ReadonlyMap<string, ReadonlySet<string>>

function routeTree(folders: Iterable<string>): Tree {
  const tree = new Map<string, Set<string>>()
  for (const folder of folders) {
    let parent = ''
    for (const name of segmentsOf(folder)) {
      tree.set(parent, (tree.get(parent) ?? new Set()).add(name))
      parent = parent ? `${parent}/${name}` : name
    }
  }
  return tree
}

type Config = Pick<ResolvedConfig, 'root' | 'routesDir' | 'backend' | 'api'>

/** `src/routes`, as far as endpoints are concerned. */
function readRoutes({ root, routesDir, api }: Config) {
  const files = treeFiles(routesDir)
  const layouts = new Map<string, string>()
  const pages = new Map<string, string>()
  for (const { folder, kind, file } of files) {
    if (kind === 'layout') layouts.set(folder, file)
    // With `api.base`, no endpoint is at the URL of a page.
    if (kind === 'page' && !basePrefix(api.base)) pages.set(urlShape(folder), folder)
  }
  const said = new Map<string, string[]>()
  const says = (file: string): string[] => {
    const names = said.get(file) ?? mayExport(file, FOR_ENDPOINTS)
    said.set(file, names)
    return names
  }
  const shown = (file: string): string => relative(root, file).split('\\').join('/')
  return {
    tree: routeTree(files.map((f) => f.folder)),
    /** The folder of the page at the URL of a path. */
    page: (path: string) => pages.get(urlShape(path)),
    /** The layouts that cover an endpoint in `folder`, outermost first. */
    covering: (folder: string) => layoutChain(layouts, folder).filter((f) => says(f).length > 0),
    /** Whether a layout can refuse a request. */
    checks: (layout: string) => says(layout).some((name) => CHECKS.includes(name)),
    /** A layout in a message, with what it says: `src/routes/(app)/+layout.ts (guard, rules)`. */
    describe(layout: string): string {
      // One that can't be read might say anything. What the author needs to know is why.
      const error = syntaxError(layout)
      if (error) throw new Error(`${shown(layout)} has a syntax error: ${error}`)
      return `${shown(layout)} (${says(layout).join(', ')})`
    },
    /** A folder in a message. */
    show: (folder: string) => shown(join(routesDir, folder)),
  }
}
type Routes = ReturnType<typeof readRoutes>

/** A folder whose URL begins an endpoint's, as a place for the endpoint. */
interface Place {
  folder: string
  /** How many segments of the endpoint's path it takes. */
  taken: number
  /** The endpoint's own folder there: `(app)/orgs/[orgId]/members`. */
  at: string
  /** In a `[[name]]` or `[...name]` folder. */
  open: boolean
  /** A parameter name that the folder and the rest of the path both have. A route can't have it twice. */
  twice: string | undefined
  /** The layouts that cover an endpoint there. */
  layouts: string[]
}

/**
 * Every folder that matches the start of a path. A group the path does not name is looked through, and counts only as
 * the folder of `page`, the page at this URL. `[[name]]` and `[...name]` folders count after the last group it names.
 */
function matches(tree: Tree, segments: readonly string[], page: string | undefined) {
  const from = namedUpTo(segments)
  const found = [{ folder: '', taken: 0 }]
  const visit = (parent: string, at: number): void => {
    const next = segments[at] ?? ''
    for (const name of tree.get(parent) ?? []) {
      const folder = parent ? `${parent}/${name}` : name
      const enter = (taken: number): void => {
        found.push({ folder, taken })
        visit(folder, taken)
      }
      if (name === next || (isParam(name) && isParam(next))) enter(at + 1)
      else if (isGroup(name)) {
        if (folder === page) found.push({ folder, taken: at })
        visit(folder, at)
      } else if (at >= from && isOpen(name)) {
        // Any segment can be there: one or none for `[[name]]`, as many as there are for `[...name]`.
        const most = isRest(name) ? segments.length : Math.min(at + 1, segments.length)
        for (let taken = at; taken <= most; taken++) enter(taken)
      }
    }
  }
  visit('', 0)
  return found.filter((m) => m.taken >= from)
}

/** The folders that match an endpoint's path, the one it belongs to, and those with a layout that one has not. */
function place(routes: Routes, segments: readonly string[], tree = routes.tree) {
  const page = routes.page(segments.join('/'))
  const all = matches(tree, segments, page).map(({ folder, taken }): Place => {
    const inside = segmentsOf(folder)
    const at = [...inside, ...segments.slice(taken)].join('/')
    const open = inside.some(isOpen)
    const twice = open ? undefined : repeated(paramNames(at))
    return { folder, taken, at, open, twice, layouts: routes.covering(folder) }
  })
  const checks = (m: Place): number => m.layouts.filter(routes.checks).length
  // Of those at one depth, the one with the fewest checks, then layouts: if they differ, another has more than it.
  const [deepest] = all
    .filter((m) => !m.open && !m.twice)
    .sort(
      (a, b) => b.taken - a.taken || checks(a) - checks(b) || a.layouts.length - b.layouts.length,
    )
  // A page and an endpoint at one URL are one route.
  const home = page === undefined ? deepest : all.find((m) => m.folder === page)
  const others = home ? all.filter((m) => missing(home, m).length > 0) : []
  return { page, all, home, others }
}

/** The layouts that cover an endpoint in `other` and not in `home`. */
const missing = (home: Place, other: Place): string[] =>
  other.layouts.filter((f) => !home.layouts.includes(f))

/** A Rust endpoint: its method, its path as written, segment by segment, and its URL under `api.base`. */
interface Endpoint {
  method: string
  segments: readonly string[]
  url: string
}

/** The path that puts an endpoint in `folder`: it names the folder's groups (`/dash/stats` → `/(app)/dash/stats`). */
function pathIn({ segments }: Endpoint, folder: string): string {
  const url = segments.filter((s) => !isGroup(s))
  const inside = segmentsOf(folder).map((name) => (isGroup(name) ? name : (url.shift() ?? name)))
  return `/${[...inside, ...url].join('/')}`
}
const write = ({ method }: Endpoint, path: string): string =>
  `write #[fyrqo::api(${method}, "${path}")]`

/** Why an endpoint can't be in a folder with one of its parameter names, and what to do. */
function clash({ segments }: Endpoint, { at, twice }: Place): { why: string; rename: string } {
  const own = paramNames(segments.join('/'))[paramNames(at).indexOf(twice ?? '')]
  return {
    why: `it calls [${own}] [${twice}], and the path has another [${twice}]`,
    rename: `rename [${twice}] in the path, and its argument`,
  }
}

/** Why no folder of `src/routes` can be the endpoint's. */
function homeless(routes: Routes, endpoint: Endpoint): string {
  const { page, all } = place(routes, endpoint.segments)
  if (page !== undefined)
    return `the page of ${endpoint.url} is in ${routes.show(page)}, and the endpoint has to be there too: ${write(endpoint, pathIn(endpoint, page))}`
  const twice = all.find((m) => m.twice)
  if (twice) {
    const { why, rename } = clash(endpoint, twice)
    return `it can't be in ${routes.show(twice.folder)}: ${why}. To fix it, ${rename}`
  }
  const group = endpoint.segments.slice(0, namedUpTo(endpoint.segments)).join('/')
  return `the path names a group, but no route file is in ${routes.show(group)}. A +layout.ts with \`export {}\` is enough`
}

/**
 * Why a layout of `other` does not cover the endpoint, and what to write when that is right and when it is not. `from`
 * is where the endpoint is then: endpoints with the same one have the same advice.
 */
function advice(routes: Routes, endpoint: Endpoint, home: Place, other: Place) {
  const { show } = routes
  const { url } = endpoint
  const lost = missing(home, other)
  /** The path that names the groups of `folder`, if that settles it with the `right` layouts. */
  const named = (
    folder: string,
    right: (layouts: string[]) => boolean,
    tree = routes.tree,
  ): string | undefined => {
    const path = pathIn(endpoint, folder)
    const then = place(routes, segmentsOf(path), tree)
    const settled = then.home && then.others.length === 0 && right(then.home.layouts)
    return settled ? write(endpoint, path) : undefined
  }

  /** What to write for an endpoint without the lost layouts, and where it can get what it needs of them. */
  const apart = (): { uncovered: string; from: string } => {
    const without = (layouts: string[]): boolean => !lost.some((f) => layouts.includes(f))
    const own = named(home.folder, without)
    if (own) return { uncovered: own, from: `a layout of ${show(home.folder)}` }
    // Else a group for endpoints, in the first folder that has the layouts of `home`.
    const names = segmentsOf(home.folder)
    const parent =
      [...names, '']
        .map((_, i) => names.slice(0, i).join('/'))
        .find((folder) => routes.covering(folder).length === home.layouts.length) ?? home.folder
    const group = [...segmentsOf(parent), OWN_GROUP].join('/')
    const there = routes.tree.get(parent) ?? new Set()
    const tree = new Map(routes.tree).set(parent, new Set(there).add(OWN_GROUP))
    const way = named(group, without, tree)
    const add = there.has(OWN_GROUP) ? '' : `add ${show(group)}/+layout.ts with \`export {}\` and `
    if (way) return { uncovered: add + way, from: `a layout of ${show(group)}` }
    const from = `${show(home.at)}/+server.ts`
    return { uncovered: `make the function an #[fyrqo::export] and call it from ${from}`, from }
  }
  const { uncovered, from } = apart()

  // Covered: the group of `other`. The layouts of `home` have to stay, unless the two folders are a choice.
  const inside = segmentsOf(other.folder)
  const closed = other.open ? inside.slice(0, inside.findIndex(isOpen)) : inside
  const wanted = other.open || other.twice ? [...home.layouts, ...lost] : lost
  const covered =
    named(closed.join('/'), (layouts) => wanted.every((f) => layouts.includes(f))) ??
    (other.twice
      ? clash(endpoint, other).rename
      : `do that too, and export what it needs from ${from}`)

  const why = other.twice
    ? `${show(other.folder)} matches ${url} too, but ${clash(endpoint, other).why}.`
    : other.open
      ? `${show(other.folder)} matches ${url} too, but a Rust endpoint can't be in a [[name]] or [...name] folder.`
      : `${show(home.folder)} and ${show(other.folder)} both match ${url}.`
  const text = `
  ${why}
  If it should not be covered, ${uncovered}.
  If it should be, ${covered}.
  The URL stays ${url}.`
  return { from, text }
}

/**
 * Gives each endpoint its folder: for a method and the path of its attribute, the route folder a `+server.ts` would be
 * in (`/orgs/[org_id]/members` → `(app)/orgs/[orgId]/members`). It throws when a guard or a `before` hook of another
 * folder that matches would be missing. `warnings` says which other layouts do not cover which endpoints.
 */
export function endpointFolders(config: Config): {
  folderOf: (method: string, path: string) => string
  warnings: () => string[]
} {
  let read: Routes | undefined
  const left = new Map<string, { layout: string; endpoints: string[]; text: string }>()
  const folderOf = (method: string, path: string): string => {
    const again = repeated(paramNames(path))
    if (again) throw new Error(`repeated path parameter [${again}] in ${path}`)
    read ??= readRoutes(config)
    const routes = read
    const segments = segmentsOf(path)
    const url = endpointPattern(segments.join('/'), config.api.base)
    const endpoint = { method, segments, url }
    const { home, others } = place(routes, segments)
    // What `backend.routes` leaves out is not served by this app: nothing can be missing.
    if (!routeKept(config.backend.routes, url)) return home?.at ?? segments.join('/')
    if (!home) throw new Error(homeless(routes, endpoint))
    const unchecked = others.find((m) => missing(home, m).some(routes.checks))
    if (unchecked)
      throw new Error(
        `${method} ${url} would not be covered by ${missing(home, unchecked).map(routes.describe).join(' and ')}.${advice(routes, endpoint, home, unchecked).text}`,
      )
    for (const layout of new Set(others.flatMap((m) => missing(home, m)))) {
      const other = others.find((m) => m.layouts.includes(layout))
      if (!other) continue
      const { from, text } = advice(routes, endpoint, home, other)
      const id = `${layout}\n${from}`
      const entry = left.get(id) ?? { layout: routes.describe(layout), endpoints: [], text }
      entry.endpoints.push(`${method} ${url}`)
      left.set(id, entry)
    }
    return home.at
  }
  const warnings = (): string[] =>
    [...left.values()].map(({ layout, endpoints, text }) => {
      const more = endpoints.length - LISTED
      const list = endpoints.slice(0, LISTED).join(', ') + (more > 0 ? ` and ${more} more` : '')
      return `${layout} does not cover the Rust endpoint${endpoints.length > 1 ? 's' : ''} ${list}.${text}`
    })
  return { folderOf, warnings }
}
