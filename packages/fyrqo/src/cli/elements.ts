import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { parseSync, Visitor } from 'oxc-parser'
import * as d from '#config/defaults'
import { scriptJson } from '#config/text'
import type { RouteFile } from '#router/scan'
import { ANY_ROUTE } from '#server/inventory'
import type { ResolvedConfig } from './config.ts'
import { boundaryFiles, elementsId, reach, routeFiles } from './inventory.ts'
import type { LoadingReport } from './loading-report.ts'

type Source = string | (() => Promise<unknown>)
type When = 'visible' | 'idle' | 'load'
type Input = Source | { load: Source; when?: When }
export type Definitions = Record<string, { from: string; when: When }>

/** Read module names without executing a browser import in the configuration process. */
export function elementDefinitions(input: Record<string, Input> = {}): Definitions {
  const definitions: Definitions = {}
  for (const tag of Object.keys(input).sort()) {
    const entry = input[tag]
    if (
      !/^[a-z][a-z0-9._]*-[a-z0-9._-]+$/.test(tag) ||
      tag === 'fyrqo-island' ||
      tag === 'fyrqo-outlet'
    )
      throw new Error(`elements: invalid or reserved custom element name "${tag}"`)
    const load = typeof entry === 'object' ? entry.load : entry
    const from =
      typeof load === 'function'
        ? /^\(\s*\)\s*=>\s*import\(\s*(['"])([^'"\\]+)\1\s*\)$/.exec(String(load))?.[2]
        : load
    if (typeof from !== 'string' || !/^(?!\/)[a-zA-Z0-9@#_./+-]+$/.test(from))
      throw new Error(
        `elements.${tag}: use a package or relative module path, or () => import('package/feature')`,
      )
    const when = (typeof entry === 'object' && entry.when) || d.ELEMENT_WHEN
    if (when !== 'visible' && when !== 'idle' && when !== 'load')
      throw new Error(`elements.${tag}: invalid loading strategy`)
    definitions[tag] = { from, when }
  }
  return definitions
}

/** Gives the bundler the loaders made here, which are on no disk. */
const loaderFiles = (modules: ReadonlyMap<string, string>): BunPlugin => ({
  name: 'fyrqo:elements',
  setup(builder) {
    const filter = /fyrqo-elements-[0-9a-f]{16}\.js$/
    builder.onResolve({ filter }, ({ path, importer }) =>
      !importer && modules.has(path) ? { path } : undefined,
    )
    builder.onLoad({ filter }, ({ path }) => {
      const contents = modules.get(path)
      return contents ? { contents, loader: 'js' } : undefined
    })
  },
})

/** Find only the tags reachable from each page, including layouts and conditional island JSX. */
export function elementEntries(
  config: ResolvedConfig,
  graph: Map<string, string[]>,
  routes: readonly RouteFile[],
  islands: Map<string, string>,
) {
  const entries = config.elements ?? {}
  const modules = new Map<string, string>()
  if (!Object.keys(entries).length || !routes.length) return
  const registrations = new Map<string, { tags: string[]; clients: string[] }>()
  const browser = new Set(islands.values())
  const local = new Map<string, string[]>()
  const used = new Set<string>()
  const timing = config.app.islands
  const args = [
    timing?.visibleMargin ?? d.ISLAND_VISIBLE_MARGIN,
    timing?.idleTimeout ?? d.ISLAND_IDLE_TIMEOUT,
    timing?.idleFallback ?? d.ISLAND_IDLE_FALLBACK,
  ]
  const library = Bun.resolveSync('#dom/elements', import.meta.dir)
  // What a page drawn without a route (an unknown address) shows: the boundaries and the layouts around them.
  const drawn = [
    ...routes.flatMap((r) => (r.page ? [{ pattern: r.pattern, from: routeFiles(r) }] : [])),
    { pattern: ANY_ROUTE, from: routes.flatMap(boundaryFiles) },
  ]
  for (const { pattern, from } of drawn) {
    const files = reach(from, graph)
    const tags = new Set<string>()
    const clients: string[] = []
    for (const file of files) {
      if (browser.has(file)) clients.push(file)
      let names = local.get(file)
      if (!names) {
        names = literalTags(file, entries)
        local.set(file, names)
      }
      for (const name of names) tags.add(name)
    }
    if (!tags.size) continue
    const ordered = [...tags].sort()
    registrations.set(pattern, { tags: ordered, clients })
    const rows = ordered.map((tag) => {
      const item = entries[tag]
      if (!item) throw new Error(`Missing definition for ${tag}`)
      used.add(tag)
      return `${scriptJson(tag)}:[()=>import(${scriptJson(item.from)}),${scriptJson(item.when)}]`
    })
    const code = `import {watchElements} from ${JSON.stringify(library)}
export const __fh = start => start()
export const __fi_Elements = () => watchElements({${rows.join(',')}},${args.map((v) => JSON.stringify(v)).join(',')})`
    const file = join(
      config.root,
      `fyrqo-elements-${Bun.SHA256.hash(JSON.stringify([rows, args]), 'hex').slice(0, 16)}.js`,
    )
    modules.set(file, code)
    islands.set(elementsId(pattern), file)
  }
  for (const tag of Object.keys(entries))
    if (!used.has(tag)) console.warn(`[fyrqo] elements: no page uses <${tag}>`)
  return {
    plugin: loaderFiles(modules),
    analyze(meta: BuildMetafile, urls: Record<string, string>, report?: LoadingReport) {
      const staticImports = new Map<string, string[]>()
      const owners = new Map<string, string[]>()
      const targets = new Map<string, Map<string, string>>()
      for (const [path, input] of Object.entries(meta.inputs)) {
        const file = resolve(path)
        if (modules.has(file)) {
          const imports = new Map<string, string>()
          for (const item of input.imports)
            if (item.original && item.entryPoint)
              imports.set(item.original, resolve(item.entryPoint))
          targets.set(file, imports)
        } else {
          const imports = input.imports
            .filter((i) => !i.external && i.kind !== 'dynamic-import')
            .map((i) => resolve(i.path))
          staticImports.set(file, imports)
          for (const target of imports) {
            const list = owners.get(target) ?? []
            list.push(file)
            owners.set(target, list)
          }
        }
      }
      for (const [pattern, { tags, clients }] of registrations) {
        const id = elementsId(pattern)
        const url = urls[id]
        const from = targets.get(islands.get(id) ?? '')
        if (!url) continue
        const eager = reach(clients, staticImports)
        const selected = tags.flatMap((tag) => {
          const item = entries[tag]
          if (!item) return []
          const target = from?.get(item.from)
          const also =
            target && eager.has(target)
              ? owners.get(target)?.find((file) => eager.has(file))
              : undefined
          const owner = also && relative(config.root, also).split('\\').join('/')
          if (owner)
            console.warn(
              `[fyrqo] elements: ${pattern} registers <${tag}> and ${owner} statically imports the same module. Choose one owner.`,
            )
          return [{ tag, when: item.when, ...(owner ? { owner } : {}) }]
        })
        report?.elements.set(pattern, { url, tags: selected })
      }
    },
  }
}

/** Pre-filter files before parsing. JSX in callbacks counts, examples in comments do not. */
function literalTags(file: string, entries: Definitions): string[] {
  if (!/\.[cm]?[jt]sx?$/.test(file) || file.includes('/node_modules/') || !existsSync(file))
    return []
  const text = readFileSync(file, 'utf8')
  if (!/<[a-z][\w.]*-/.test(text)) return []
  const found = new Set<string>()
  const visitor = new Visitor({
    JSXOpeningElement({ name }) {
      if (name.type === 'JSXIdentifier' && entries[name.name]) found.add(name.name)
    },
  })
  visitor.visit(parseSync(file, text).program)
  return [...found]
}
