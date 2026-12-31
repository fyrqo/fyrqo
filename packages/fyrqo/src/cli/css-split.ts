/**
 * `css.split` (RFC 0009): which CSS files each route reaches, which of them go into the shared sheet, and where
 * a page now gets two files in another order than the one stylesheet had them.
 */
import { dirname, resolve } from 'node:path'
import type { BuildMetafile } from 'bun'
import type { BoundaryFile, ScanResult } from '#router/scan'
import { CSS_COMMENT, CSS_ESCAPE, CSS_STRING, withoutComments } from './css-tokens.ts'

/** A page route and the files it is made of: its layouts from the root down, then its page. */
export interface RouteSources {
  pattern: string
  files: string[]
}

/** The stylesheets of a split build: the shared one's files, and each route's own (shared ones left out). */
export interface CssPlan {
  shared: string[]
  /** Route pattern → its own files, in its import order. A route with none is not listed. */
  routes: Map<string, string[]>
  /** Ordered boundaries in each route's own files. Only reusable layout prefixes get a boundary. */
  cuts?: Map<string, number[]>
  /** The order one stylesheet would have them in: what a page's order is compared with. */
  order: string[]
}

/** Two plans that give every page the same files in the same order. */
export const samePlan = (a: CssPlan | undefined, b: CssPlan | undefined): boolean => {
  const key = (plan: CssPlan | undefined) =>
    plan && JSON.stringify([plan.shared, [...plan.routes], [...(plan.cuts ?? [])]])
  return key(a) === key(b)
}

/** A module graph: by absolute path, each module's imports in source order. */
export type ImportGraph = Map<string, string[]>

/** The module graph of a build. */
export function importGraph(metafile: BuildMetafile | undefined, base: string): ImportGraph {
  const graph: ImportGraph = new Map()
  for (const [key, input] of Object.entries(metafile?.inputs ?? {})) {
    if (key.includes(':')) continue
    graph.set(
      resolve(base, key),
      // A split build has a file of its own for a dynamic import, and says which module that is.
      input.imports
        .filter((i) => (i.entryPoint || !i.external) && !i.path.includes(':'))
        .map((i) => resolve(base, i.entryPoint || i.path)),
    )
  }
  return graph
}

/**
 * The CSS files `roots` reach, in the order they apply: depth first, each module's imports in source order (as ES
 * modules run), each file once.
 */
export function reachedCss(graph: ImportGraph, roots: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    if (file.endsWith('.css')) {
      out.push(file)
      return
    }
    for (const next of graph.get(file) ?? []) visit(next)
  }
  for (const root of roots) visit(root)
  return out
}

/**
 * The CSS files that modules reach, on the server and in the browser. What only browser code imports (a dialog that a
 * click loads) comes last: it takes no place among the others.
 */
export function cssReach(graph: ImportGraph, browser?: ImportGraph): (roots: string[]) => string[] {
  if (!browser?.size) return (roots) => reachedCss(graph, roots)
  const both = new Map(graph)
  for (const [file, imports] of browser) both.set(file, [...(graph.get(file) ?? []), ...imports])
  return (roots) => [...new Set([...reachedCss(graph, roots), ...reachedCss(both, roots)])]
}

/** Where the CSS comes from: the page routes and the files whose CSS any page may show. */
export interface CssSources {
  /** The page routes, sorted by id, each with its files. */
  routes: RouteSources[]
  /** The root layout, the error and not-found pages with their layouts, and `+loading`. */
  everywhere: string[]
  /** The root layout (each, with route groups), sorted. */
  root: string[]
}

/** The CSS sources of a scan. */
export function cssSources(scan: ScanResult, routesDir: string): CssSources {
  const routes: RouteSources[] = []
  const root = new Set<string>()
  const everywhere = new Set<string>()
  // An error page shows under a URL that may match no route, so it links only the shared sheet: its layouts' CSS
  // is shared too.
  const boundary = (b: BoundaryFile): void => {
    everywhere.add(b.file)
    for (const l of b.layouts) everywhere.add(l)
  }
  // By id, as the folders sort: the order does not depend on how the routes were found.
  const sorted = [...scan.routes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const r of sorted) {
    if (!r.page) continue
    routes.push({ pattern: r.pattern, files: [...r.layouts, r.page] })
    // The root layout wraps every page; the boundaries and `+loading` can show on any of them.
    for (const l of r.layouts)
      if (dirname(l) === routesDir) {
        root.add(l)
        everywhere.add(l)
      }
    for (const b of [r.error, r.notFound]) if (b) boundary(b)
    if (r.loading) everywhere.add(r.loading)
  }
  for (const f of scan.fallbacks) for (const b of [f.error, f.notFound]) if (b) boundary(b)
  for (const l of scan.loading) everywhere.add(l.file)
  if (scan.notFound) everywhere.add(scan.notFound)
  return { routes, everywhere: [...everywhere], root: [...root].sort() }
}

/**
 * The order the CSS files apply in, the same on every build: the import graph walked depth first, each module's
 * imports in source order, first visit wins, from `first` (`app.css`), then the root layout, then the routes by id
 * (their layouts, then their page), then the boundaries, then what only browser code imports; what only other modules
 * import (`rest`, as the bundler met them) last, by path. Not the order the bundler loads files in, which varies from
 * build to build.
 */
export function cssOrder(
  graph: ImportGraph,
  sources: CssSources,
  first: string[],
  rest: string[] = [],
  browser?: ImportGraph,
): string[] {
  const roots = [...sources.root, ...sources.routes.flatMap((r) => r.files), ...sources.everywhere]
  const walked = new Set([...first, ...cssReach(graph, browser)(roots)])
  return [...walked, ...rest.filter((f) => !walked.has(f)).sort()]
}

/**
 * Splits the CSS: `first` (`app.css`) and what `everywhere` reaches are shared, so is a file more than `threshold`
 * of the routes reach (`css.shared`); the rest is each route's own. `order` is the one stylesheet's order, which
 * the shared sheet keeps.
 */
export function planCss(
  graph: ImportGraph,
  sources: Pick<CssSources, 'routes' | 'everywhere'>,
  first: string[],
  order: string[],
  threshold: number,
  layout = false,
  browser?: ImportGraph,
): CssPlan {
  const reach = cssReach(graph, browser)
  const shared = new Set([...first, ...reach(sources.everywhere)])
  const reached = sources.routes.map((r) => ({ pattern: r.pattern, css: reach(r.files) }))
  const count = new Map<string, number>()
  for (const r of reached) for (const f of r.css) count.set(f, (count.get(f) ?? 0) + 1)
  for (const [f, n] of count) if (n / Math.max(1, reached.length) > threshold) shared.add(f)
  const positions = new Map(order.map((file, index) => [file, index]))
  const rank = (file: string) => positions.get(file) ?? order.length
  const routes = new Map<string, string[]>()
  for (const r of reached) {
    const own = r.css.filter((f) => !shared.has(f))
    if (own.length > 0) routes.set(r.pattern, own)
  }
  const plan: CssPlan = { shared: [...shared].sort((a, b) => rank(a) - rank(b)), routes, order }
  if (layout) plan.cuts = layoutCuts(graph, sources.routes, routes, shared)
  return plan
}

interface Prefix {
  end: number
  consumers: number
  first: string
  varies: boolean
}

/**
 * A layout can be shared only where the scanner supplies the same ancestry and the same ordered
 * CSS prefix. Keep the full routes intact for conflict diagnostics. No second route matcher.
 */
function layoutCuts(
  graph: ImportGraph,
  sources: RouteSources[],
  routes: Map<string, string[]>,
  shared: Set<string>,
): Map<string, number[]> {
  const cache = new Map<string, string[]>()
  const prefixes = new Map<string, Prefix>()
  const candidates = new Map<string, Prefix[]>()
  for (const { pattern, files } of sources) {
    const own = routes.get(pattern)
    if (!own) continue
    const signature = JSON.stringify(own)
    const seen = new Set<string>()
    const sequence: Prefix[] = []
    const ancestry: string[] = []
    for (const layout of files.slice(0, -1)) {
      ancestry.push(layout)
      let local = cache.get(layout)
      if (!local) {
        local = reachedCss(graph, [layout]).filter((file) => !shared.has(file))
        cache.set(layout, local)
      }
      const start = seen.size
      for (const file of local) seen.add(file)
      if (seen.size === start) continue
      const key = JSON.stringify([ancestry, [...seen]])
      let prefix = prefixes.get(key)
      if (!prefix) {
        prefix = { end: seen.size, consumers: 0, first: signature, varies: false }
        prefixes.set(key, prefix)
      }
      prefix.consumers++
      if (signature !== prefix.first) prefix.varies = true
      sequence.push(prefix)
    }
    if (sequence.length) candidates.set(pattern, sequence)
  }
  const cuts = new Map<string, number[]>()
  for (const [pattern, sequence] of candidates) {
    // Adjacent layouts that always travel together cost only one request. A layout-only page
    // still contributes to reuse even though its last boundary is already the end of the sheet.
    const ends = sequence
      .filter((prefix, i) => prefix.varies && prefix.consumers !== sequence[i + 1]?.consumers)
      .map((prefix) => prefix.end)
    if (ends.length) cuts.set(pattern, ends)
  }
  return cuts
}

/** Opaque at-rules: what is inside them is not a style rule's selector (`@keyframes` steps, `@font-face`). */
const OPAQUE =
  /^@(?:-\w+-)?(?:keyframes|font-face|page|property|counter-style|font-feature-values)\b/i

/** The marks that structure a sheet, and the text between them that may hold the same characters. */
const marks = (characters: string): RegExp =>
  new RegExp(`${CSS_COMMENT}|${CSS_STRING}|${CSS_ESCAPE}|[${characters}]`, 'g')
const BLOCKS = marks('{};')
const LIST = marks(String.raw`()[\],`)

/**
 * What a sheet sets: the properties of each style rule by its selector as written, minified. Those of a rule nested in
 * another one count for the outer one.
 */
export function selectors(css: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  // A selector belongs to every enclosing @scope. Conditional groups keep that
  // context. Inside style rules and opaque blocks (such as @keyframes), there is none.
  const open: { prefix: string | null; sets: Set<string>[] }[] = []
  let start = 0
  for (const { 0: mark, index } of css.matchAll(BLOCKS)) {
    const around = open.at(-1)
    if (mark === '{') {
      const prelude = withoutComments(css.slice(start, index)).trim()
      const prefix = around ? around.prefix : ''
      const sets = around?.sets ?? []
      if (prefix === null || OPAQUE.test(prelude)) open.push({ prefix: null, sets })
      else if (/^@scope(?=\s|\(|$)/i.test(prelude))
        open.push({ prefix: `${prefix}@scope ${prelude.slice(6).trim()} `, sets })
      else if (prelude.startsWith('@')) open.push({ prefix, sets })
      else {
        const own = topLevel(prelude).map((part) => {
          const selector = prefix + part.replace(/\s+/g, ' ').trim()
          const set = out.get(selector) ?? new Set<string>()
          out.set(selector, set)
          return set
        })
        open.push({ prefix: null, sets: own })
      }
    } else if (mark === '}' || mark === ';') {
      const name = /^\s*([\w-]+)\s*:/.exec(withoutComments(css.slice(start, index)))?.[1]
      if (name) for (const set of around?.sets ?? []) set.add(name)
      if (mark === '}') open.pop()
    } else continue
    start = index + 1
  }
  return out
}

/** Properties that one shorthand or one size sets together, though their names begin differently. */
const TOGETHER: readonly [RegExp, string][] = [
  [/^(?:top|right|bottom|left)$/, 'inset'],
  [/^(?:(?:min|max)-)?(?:width|height|inline-size|block-size)$/, 'size'],
  [/^(?:align|justify|place)-/, 'place'],
  [/^(?:row|column|grid|grid-row|grid-column)-gap$/, 'gap'],
  [/^columns?(?:-|$)/, 'column'],
  [/^line-height$/, 'font'],
  [/^white-space(?:-|$)|^text-wrap/, 'wrap'],
]

/** The properties that one belongs to: `border` for `border-top-color`. */
function familyOf(property: string): string {
  const name = property.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, '')
  return TOGETHER.find(([names]) => names.test(name))?.[1] ?? name.replace(/-.*/, '')
}

/** A property of `b` that can take the place of one in `a`, or the other way round. */
function sharedProperty(a: ReadonlySet<string>, b: ReadonlySet<string>): string | undefined {
  // `all` sets every property but the custom ones.
  const plain = new Set([...a].filter((name) => !name.startsWith('--')).map(familyOf))
  return [...b].find((name) =>
    name.startsWith('--')
      ? a.has(name)
      : plain.has(familyOf(name)) || plain.has('all') || (name === 'all' && plain.size > 0),
  )
}

/** A selector list's parts, split at its top-level commas (not those in `:is(a, b)`). */
function topLevel(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (const { 0: mark, index } of list.matchAll(LIST)) {
    if (mark === '(' || mark === '[') depth++
    else if (mark === ')' || mark === ']') depth--
    else if (mark === ',' && depth === 0) {
      parts.push(list.slice(from, index))
      from = index + 1
    }
  }
  parts.push(list.slice(from))
  return parts.filter((p) => p.trim())
}

/** Two files that set the same property of a selector and reach some pages in another order than one stylesheet had them. */
export interface CssConflict {
  /** The file that came first in the one stylesheet, and the one after it. */
  files: [string, string]
  selector: string
  /** A property that both set. */
  property: string
  routes: string[]
}

/**
 * Where splitting changes the cascade: on each route the shared files then its own, against `plan.order` (the one
 * stylesheet's). Two files whose relative order flipped matter only when they set a property of one selector.
 */
export function cssConflicts(
  plan: CssPlan,
  selectorsOf: (file: string) => ReadonlyMap<string, ReadonlySet<string>>,
): CssConflict[] {
  /** By pair of files: the conflict, or `null` when they set nothing in common. */
  const found = new Map<string, CssConflict | null>()
  const order = new Map(plan.order.map((file, index) => [file, index]))
  for (const [pattern, own] of plan.routes) {
    const page = [...plan.shared, ...own]
    for (let i = 0; i < page.length; i++)
      for (let j = i + 1; j < page.length; j++) {
        const a = page[i] ?? ''
        const b = page[j] ?? ''
        // `a` comes first on this page: the one stylesheet had `b` first.
        if ((order.get(a) ?? -1) <= (order.get(b) ?? -1)) continue
        const key = `${b}\n${a}`
        let known = found.get(key)
        if (known === undefined) {
          const theirs = selectorsOf(a)
          known = null
          for (const [selector, properties] of selectorsOf(b)) {
            const property = sharedProperty(theirs.get(selector) ?? new Set(), properties)
            if (property === undefined) continue
            known = { files: [b, a], selector, property, routes: [] }
            break
          }
          found.set(key, known)
        }
        known?.routes.push(pattern)
      }
  }
  return [...found.values()].filter((c): c is CssConflict => c !== null)
}
