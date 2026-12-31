/**
 * The script inventory (RFC 0018, PCI DSS 4.0 requirements 6.4.3 and 11.6.1): `security/scripts.json` lists, by
 * route, every script a page can run, its hash, and why it is there, with the security headers each path gets.
 * Both runtimes compare pages with it when `security.report` is on (`#server/inventory`, crates/fyrqo/src/inventory.rs).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BuildMetafile } from 'bun'
import { type HeaderRule, scriptHash, securityRule } from '#config/headers'
import type { RouteFile } from '#router/scan'
import {
  ANY_ROUTE,
  type AppOptions,
  type ClientManifest,
  inlineScriptsOf,
  pageScripts,
} from '#server'
import type { InventoryScript, ScriptInventory, ScriptReason } from '#spec'
import { documentScripts } from './headers.ts'

/** Where the inventory goes, under the build output. */
export const INVENTORY_FILE = join('security', 'scripts.json')

/** What each reason means: the justification a review asks for. */
const REASONS: Record<ScriptReason, string> = {
  loader:
    "Fyrqo's island loader: starts the interactive parts of a page (islands). Inline, on pages that have any.",
  island:
    "An island's module, a chunk it imports, or its translations: the code of an interactive part of the page.",
  router:
    "The client router (`navigation: 'client'`) and the chunks it imports: links and forms update the page in place.",
  'before-paint':
    "A before-paint module (`app.beforePaint`, a store's `persist.reflect`): sets attributes on `<html>` before the first paint, so the page doesn't flash.",
  preference:
    "Sets the reader's preferences (`preference()`: theme, text size) on `<html>` before the first paint of a prerendered page.",
  locale: "Opens the reader's locale on a prerendered page (`i18n` routing `query` or `none`).",
  'import-map':
    "The import map with each module's hash (`security.sri`): the browser refuses a module whose file changed.",
  'speculation-rules':
    'Speculation Rules: the browser prerenders the pages links point to (`app.prerender`). Rules, not code, but a CSP counts them as scripts.',
  streaming: 'Moves a streamed region into place when its data arrives (pages with `<Suspense>`).',
  head: "A script in `app.head` of `fyrqo.config.ts`, or one the build put there (the PWA's).",
  app: "The app's own (`security.scripts`), with its reason in `why`.",
}

const UNLISTED = [
  {
    script: 'script#fyrqo-state[type="application/json"], script[data-fyrqo-state]',
    why: "The state handoff: the page's data for its islands, as JSON. The browser never runs it, so a CSP doesn't apply, and its text changes with each page's data, so no hash could list it.",
  },
]

/** What the build knows that the inventory is made from. */
export interface InventoryInput {
  /** The routes the build serves. */
  routes: readonly RouteFile[]
  /** The server bundle's import graph (paths relative to `cwd`): which islands each route can render. */
  server: BuildMetafile | undefined
  cwd: string
  /** Island module id → its source file. */
  islands: ReadonlyMap<string, string>
  manifest: ClientManifest
  /** Client file URL → the URLs it imports. */
  imports: ReadonlyMap<string, readonly string[]>
  /** Client file URL → `sha384-…`. */
  files: Readonly<Record<string, string>>
  options: AppOptions
  /** The resolved `security` and `headers` rules. */
  rules: readonly HeaderRule[]
  /** `security.scripts`. */
  declared: Readonly<Record<string, string>> | undefined
}

/** Every file `from` reaches through imports (static or dynamic), itself included. */
export function reach(
  from: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const seen = new Set<string>()
  const queue = [...from]
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    if (seen.has(f)) continue
    seen.add(f)
    queue.push(...(edges.get(f) ?? []))
  }
  return seen
}

/** The server bundle's import graph by absolute path. */
function serverGraph(meta: BuildMetafile, cwd: string): Map<string, string[]> {
  const graph = new Map<string, string[]>()
  for (const [key, input] of Object.entries(meta.inputs)) {
    if (key.includes(':')) continue
    graph.set(
      resolve(cwd, key),
      input.imports.filter((i) => !i.path.includes(':')).map((i) => resolve(cwd, i.path)),
    )
  }
  return graph
}

/** The id of the entry that loads the elements on a route's page. */
export const elementsId = (pattern: string): string => `:elements:${pattern}`

/** The island ids a route can render: those its page, layouts and boundaries import, however deep. */
export function routeIslands(
  route: RouteFile,
  graph: Map<string, string[]> | undefined,
  islands: ReadonlyMap<string, string>,
): string[] {
  if (!graph) return [...islands.keys()]
  const reached = reach(routeFiles(route), graph)
  return [...islands].flatMap(([id, file]) =>
    reached.has(resolve(file)) || id === elementsId(route.pattern) ? [id] : [],
  )
}

const absolute = (files: readonly (string | undefined)[]): string[] =>
  files.flatMap((f) => (f === undefined ? [] : [resolve(f)]))

/** The error and not-found pages nearest to this route, with the layouts around them. */
export const boundaryFiles = ({ error, notFound }: RouteFile): string[] =>
  absolute([error?.file, ...(error?.layouts ?? []), notFound?.file, ...(notFound?.layouts ?? [])])

/** Only the layouts and boundaries that can render on this route. */
export function routeFiles(route: RouteFile): string[] {
  return [
    ...absolute([route.page, ...route.layouts]),
    ...boundaryFiles(route),
    ...absolute([route.loading]),
  ]
}

/** Adds scripts to a route's list, each once (by URL, else by hash). */
function adder(list: InventoryScript[]): (s: InventoryScript) => void {
  const seen = new Set<string>()
  return (s) => {
    const key = s.src ?? s.hash ?? ''
    if (seen.has(key)) return
    seen.add(key)
    list.push(s)
  }
}

/** Every header `security` can set, in lower case: those of the strict preset, with the CSP either way. */
const SECURITY_HEADERS = new Set(
  [false, true].flatMap((cspReportOnly) =>
    Object.keys(securityRule({ preset: 'strict', cspReportOnly }, 'production', []).set).map((n) =>
      n.toLowerCase(),
    ),
  ),
)

/** The security headers of the rules: only `security`'s headers, the rules that set none left out. */
function securityRules(rules: readonly HeaderRule[]): HeaderRule[] {
  const named = (n: string): boolean => SECURITY_HEADERS.has(n.toLowerCase())
  return rules.flatMap((r) => {
    const set = Object.fromEntries(Object.entries(r.set ?? {}).filter(([n]) => named(n)))
    const remove = (r.remove ?? []).filter(named)
    return Object.keys(set).length + remove.length > 0 ? [{ path: r.path, set, remove }] : []
  })
}

/** The inventory of a build. */
export async function scriptInventory(input: InventoryInput): Promise<ScriptInventory> {
  const { manifest, files, imports } = input
  const inline = await Promise.all(
    inlineScriptsOf(manifest, input.options).map(async (s) => ({
      reason: s.reason,
      hash: (await scriptHash(s.text)).slice(1, -1),
    })),
  )
  const file = (src: string, reason: ScriptReason): InventoryScript => {
    const hash = files[src]
    return hash ? { hash, src, reason } : { src, reason }
  }
  // Every page: `app.head`'s files, and the app's own scripts.
  const shared: InventoryScript[] = []
  for (const s of pageScripts(input.options.head ?? ''))
    if (s.src !== undefined)
      shared.push(
        s.integrity ? { hash: s.integrity, src: s.src, reason: 'head' } : file(s.src, 'head'),
      )
  for (const [key, why] of Object.entries(input.declared ?? {}))
    shared.push(
      /^sha(256|384|512)-/.test(key)
        ? { hash: key, reason: 'app', why }
        : { src: key, reason: 'app', why },
    )
  const islandFiles = (id: string): string[] => {
    const url = manifest.islands[id]
    const from = [...(url ? [url] : []), ...Object.values(manifest.i18n?.[id] ?? {})]
    return [...reach(from, imports)]
  }
  const routerFiles = manifest.router ? [...reach([manifest.router], imports)] : []
  const graph = input.server ? serverGraph(input.server, input.cwd) : undefined
  const listFor = (ids: readonly string[]): InventoryScript[] => {
    const list: InventoryScript[] = []
    const add = adder(list)
    const modules = ids.length > 0 || routerFiles.length > 0
    for (const s of inline) {
      if (s.reason === 'loader' && ids.length === 0) continue
      if (s.reason === 'import-map' && !modules) continue
      add(s)
    }
    for (const s of shared) add(s)
    for (const src of routerFiles) add(file(src, 'router'))
    for (const id of ids) for (const src of islandFiles(id)) add(file(src, 'island'))
    return list
  }
  const routes: Record<string, InventoryScript[]> = {}
  for (const r of input.routes)
    if (r.page) routes[r.pattern] = listFor(routeIslands(r, graph, input.islands))
  // The API reference page has no route: its own scripts are among those of an address without one.
  const documents = await Promise.all(
    (input.options.builtins ?? []).flatMap(documentScripts).map(scriptHash),
  )
  const why = 'The API reference page, which `apiDocs()` serves.'
  routes[ANY_ROUTE] = [
    ...listFor([...input.islands.keys()]),
    ...documents.map((hash) => ({ hash: hash.slice(1, -1), reason: 'app' as const, why })),
  ]
  const body = {
    version: 1,
    reasons: REASONS,
    routes,
    headers: securityRules(input.rules),
    unlisted: UNLISTED,
  }
  return { ...body, build: Bun.hash(JSON.stringify(body)).toString(36) }
}

/** Writes the inventory to `security/scripts.json` under `outDir`. */
export function writeInventory(outDir: string, inventory: ScriptInventory): void {
  const file = join(outDir, INVENTORY_FILE)
  mkdirSync(join(outDir, 'security'), { recursive: true })
  writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`)
}

/** The client build's import graph, by URL (`/_fyrqo/…`). */
export function clientImports(meta: BuildMetafile | undefined) {
  const url = (path: string): string => `/${path.split('\\').join('/').replace(/^\.\//, '')}`
  const all = new Map<string, string[]>()
  const direct = new Map<string, string[]>()
  for (const [path, out] of Object.entries(meta?.outputs ?? {})) {
    const imports = out.imports.filter((i) => !i.path.includes(':'))
    const file = url(path)
    all.set(
      file,
      imports.map((i) => url(i.path)),
    )
    direct.set(
      file,
      imports.filter((i) => i.kind !== 'dynamic-import').map((i) => url(i.path)),
    )
  }
  return { all, direct }
}

/**
 * Record only static JS below multiple entries, bounded by the opt-in raw-byte limit. The
 * renderer chooses among these candidates using the distinct roots actually on the page.
 */
export function sharedImports(
  manifest: ClientManifest,
  direct: ReadonlyMap<string, readonly string[]>,
  sizes: readonly { file: string; bytes: number }[],
  budget: number,
): ClientManifest['sharedImports'] {
  if (!budget || !Number.isSafeInteger(budget) || budget < 0) return
  const roots = new Set(Object.values(manifest.islands))
  if (manifest.router) roots.add(manifest.router)
  if (roots.size < 2) return
  const bytes = new Map(sizes.map((s) => [`/${s.file.split('\\').join('/')}`, s.bytes]))
  const first = new Map<string, string>()
  const candidates: Record<string, Record<string, number>> = {}
  for (const root of roots) {
    // Breadth first, so the nearest imports are considered first. A cycle or a second
    // path within one entry never makes a dependency shared.
    const pending = new Set([root])
    for (const file of pending) {
      for (const child of direct.get(file) ?? []) pending.add(child)
      const size = bytes.get(file)
      if (!size || size > budget || roots.has(file)) continue
      const owner = first.get(file)
      if (owner === undefined) first.set(file, root)
      else {
        candidates[owner] ??= {}
        candidates[root] ??= {}
        candidates[owner][file] = size
        candidates[root][file] = size
      }
    }
  }
  if (Object.keys(candidates).length) return candidates
}

/** Split each route's total by how its modules are reached, without narrowing the security inventory. */
export function writeSizes(
  workDir: string,
  inventory: ScriptInventory,
  manifest: ClientManifest,
  direct: ReadonlyMap<string, readonly string[]>,
  sizes: readonly { file: string; brotli: number }[],
  budgetKB: number,
) {
  const bytes = new Map(sizes.map((s) => [`/${s.file.split('\\').join('/')}`, s.brotli]))
  const entries = new Set(Object.values(manifest.islands))
  if (manifest.router) entries.add(manifest.router)
  const total = (files: string[]) => files.reduce((sum, file) => sum + (bytes.get(file) ?? 0), 0)
  const routes = Object.fromEntries(
    Object.entries(inventory.routes ?? {}).map(([route, scripts]) => {
      const files = [...new Set(scripts.flatMap((s) => (s.src && bytes.has(s.src) ? [s.src] : [])))]
      const roots = files.filter((file) => entries.has(file))
      const statics = reach(roots, direct)
      const lazy = files.filter((file) => !statics.has(file))
      return [
        route,
        { files, brotli: total(files), lazyFiles: lazy.length, lazyBrotli: total(lazy) },
      ]
    }),
  )
  mkdirSync(workDir, { recursive: true })
  writeFileSync(
    join(workDir, 'sizes.json'),
    JSON.stringify({
      routes,
      budgetKB,
      brotli: sizes.reduce((sum, s) => sum + s.brotli, 0),
    }),
  )
  return routes
}
