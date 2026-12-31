import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import type { BuildMetafile } from 'bun'
import { type IslandCause, islandCauses, type ReactiveLookup } from '#compiler'
import { reach } from './inventory.ts'

/** One island module of the browser build: why it is one, and the JavaScript it brings. */
export interface IslandEntry {
  file: string
  url: string
  components: IslandCause[]
  /** The route patterns whose pages can have it. */
  routes: string[]
  /** Brotli bytes of its module and of all it imports statically. */
  brotli: number
  /** The part of them that no other island and not the router needs: what the page saves without it. */
  own: number
  /** What the own part is made of, largest first: files of the app and packages, in minified bytes. */
  parts: { from: string; bytes: number }[]
}

interface Input {
  root: string
  /** The files of the islands, by id. */
  islands: ReadonlyMap<string, string>
  manifest: { islands: Record<string, string>; router?: string }
  direct: ReadonlyMap<string, readonly string[]>
  outputs: BuildMetafile['outputs']
  brotli: (url: string) => number
  routesOf: (id: string) => string[]
  reactive: ReactiveLookup
}

const slashes = (path: string): string => path.split('\\').join('/')

/** The package of a file, by its last `node_modules`, or the file itself from the project's root. */
function origin(root: string, path: string): string {
  const [, name] = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(slashes(path)) ?? []
  return name ?? slashes(relative(root, path))
}

/** Every island module with its reason and its size, the one that adds the most first. */
export function islandReport(input: Input): IslandEntry[] {
  const { root, manifest, direct } = input
  // Entries that the build makes itself (the elements of a page) have no file of the app.
  const modules = [...input.islands].filter(([id]) => !id.startsWith(':'))
  const reached = new Map(
    Object.values(manifest.islands).map((url) => [url, reach([url], direct)] as const),
  )
  if (manifest.router) reached.set(manifest.router, reach([manifest.router], direct))
  const users = new Map<string, number>()
  for (const files of reached.values())
    for (const file of files) users.set(file, (users.get(file) ?? 0) + 1)
  const outputs = new Map(
    Object.entries(input.outputs).map(([path, output]) => [
      `/${slashes(path).replace(/^\.\//, '')}`,
      output,
    ]),
  )
  const size = (files: readonly string[]) => files.reduce((sum, f) => sum + input.brotli(f), 0)
  return modules
    .map(([id, file]) => {
      const url = manifest.islands[id] ?? ''
      const files = [...(reached.get(url) ?? [])]
      const own = files.filter((f) => users.get(f) === 1)
      const parts = new Map<string, number>()
      for (const name of own)
        for (const [path, { bytesInOutput }] of Object.entries(outputs.get(name)?.inputs ?? {})) {
          const from = origin(root, path)
          parts.set(from, (parts.get(from) ?? 0) + bytesInOutput)
        }
      return {
        file: slashes(relative(root, file)),
        url,
        components: islandCauses(readFileSync(file, 'utf8'), file, input.reactive),
        routes: input.routesOf(id),
        brotli: size(files),
        own: size(own),
        parts: [...parts]
          .map(([from, bytes]) => ({ from, bytes }))
          .filter(({ bytes }) => bytes > 0)
          .sort((a, b) => b.bytes - a.bytes),
      }
    })
    .sort((a, b) => b.own - a.own)
}

/** The most islands that the terminal names. The report has them all. */
const SHOWN = 12

/** The report in lines for the terminal. */
export function islandLines(islands: readonly IslandEntry[]): string[] {
  const kib = (bytes: number) => `${(bytes / 1024).toFixed(2)} KiB`
  const lines = islands.slice(0, SHOWN).flatMap((island) => {
    const [first] = island.parts
    const most = first && first.from !== island.file ? ` · most from ${first.from}` : ''
    return [
      `  ${island.file} · adds ${kib(island.own)} of ${kib(island.brotli)}${most}`,
      ...island.components.map((c) => `    ${c.component} · ${c.by}, line ${c.line}`),
    ]
  })
  if (!lines.length) return []
  const left = islands.length - SHOWN
  return ['islands · why each is one, and the JavaScript it adds', ...lines].concat(
    left > 0 ? [`  and ${left} more in loading.json`] : [],
  )
}
