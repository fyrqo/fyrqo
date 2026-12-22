import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BunPlugin } from 'bun'
import * as d from '#config/defaults'
import { scriptJson } from '#config/text'
import type { ResolvedConfig } from './config.ts'
import type { CssSources } from './css-split.ts'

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

/** Find only the tags reachable from each page, including layouts and conditional island JSX. */
export function elementEntries(
  config: ResolvedConfig,
  graph: Map<string, string[]>,
  sources: CssSources,
  islands: Map<string, string>,
) {
  const entries = config.elements ?? {}
  const modules = new Map<string, string>()
  if (!Object.keys(entries).length || !sources.routes.length) return
  const local = new Map<string, string[]>()
  const used = new Set<string>()
  const timing = config.app.islands
  const args = [
    timing?.visibleMargin ?? d.ISLAND_VISIBLE_MARGIN,
    timing?.idleTimeout ?? d.ISLAND_IDLE_TIMEOUT,
    timing?.idleFallback ?? d.ISLAND_IDLE_FALLBACK,
  ]
  const library = Bun.resolveSync('#dom/elements', import.meta.dir)
  for (const route of sources.routes) {
    const files = new Set([...route.files, ...sources.everywhere])
    const tags = new Set<string>()
    for (const file of files) {
      for (const next of graph.get(file) ?? []) files.add(next)
      let names = local.get(file)
      if (!names) {
        names = []
        if (/\.[cm]?[jt]sx?$/.test(file) && !file.includes('/node_modules/') && existsSync(file)) {
          const text = readFileSync(file, 'utf8')
          for (const [, tag] of text.matchAll(/<([a-z][\w.]*-[\w.-]+)(?=[\s/>])/g))
            if (tag && entries[tag]) names.push(tag)
        }
        local.set(file, names)
      }
      for (const name of names) tags.add(name)
    }
    if (!tags.size) continue
    const rows = [...tags].sort().map((tag) => {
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
    islands.set(`:elements:${route.pattern}`, file)
  }
  for (const tag of Object.keys(entries))
    if (!used.has(tag)) console.warn(`[fyrqo] elements: no page uses <${tag}>`)
  const plugin: BunPlugin = {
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
  }
  return plugin
}
