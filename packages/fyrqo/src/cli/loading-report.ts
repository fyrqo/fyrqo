import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type CssSources, reachedCss } from './css-split.ts'
import type { clientImports } from './inventory.ts'

type Graph = ReturnType<typeof clientImports>
type Entry = 'immediate' | 'load' | 'idle' | 'visible' | 'interaction'
export type DocumentScripts = Record<Entry, Set<string>>
export type Alternatives = { kind: 'picture' | 'image' | 'preload'; candidates: string[] }
type Chunk = { file: string; brotli: number; imports: string[]; dynamic: string[] }

/** Walk static edges first. One predecessor per chunk gives a path even through cycles and shared code. */
function profile(
  entries: DocumentScripts,
  inventory: readonly string[],
  chunks: Map<string, Chunk>,
) {
  const assigned = new Set<string>()
  const later = new Map<string, string>()
  function group(roots: Iterable<string>, dynamic = false) {
    let brotli = 0
    const files: { file: string; from?: string }[] = []
    const queue = new Map<string, string | undefined>()
    for (const root of roots) queue.set(root, dynamic ? later.get(root) : undefined)
    for (const [file, from] of queue) {
      if (assigned.has(file)) continue
      const chunk = chunks.get(file)
      if (!chunk) continue
      assigned.add(file)
      files.push(from ? { file, from } : { file })
      brotli += chunk.brotli
      for (const child of chunk.imports) if (!queue.has(child)) queue.set(child, file)
      for (const child of chunk.dynamic) {
        if (!later.has(child)) later.set(child, file)
        if (dynamic && !queue.has(child)) queue.set(child, file)
      }
    }
    return { brotli, files }
  }
  const immediate = group(entries.immediate)
  const load = group(entries.load)
  const idle = group(entries.idle)
  const visible = group(entries.visible)
  const interaction = group(entries.interaction)
  const dynamic = group(later.keys(), true)
  const omitted = inventory.filter((file) => !assigned.has(file))
  const inventoryOnly = {
    files: omitted,
    brotli: omitted.reduce((sum, file) => sum + (chunks.get(file)?.brotli ?? 0), 0),
  }
  return { immediate, load, idle, visible, interaction, dynamic, inventoryOnly }
}

export interface CssOutput {
  /** Content ID. Inline styles have no href, and their source is never written to a report. */
  id: string
  href?: string
  brotli: number
  shared: boolean
  routes: string[]
}

/** Explain the actual split using the same route traversal and sharing decision as the CSS planner. */
export function cssCoverage(
  root: string,
  sources: CssSources,
  graph: Map<string, string[]>,
  order: string[],
  first: string[],
  shared: readonly string[] | undefined,
  threshold: number,
) {
  const forced = new Set(reachedCss(graph, sources.everywhere))
  const layouts = new Set(reachedCss(graph, sources.root))
  const common = new Set(shared)
  const routes = new Map<string, string[]>()
  for (const route of sources.routes) {
    for (const file of reachedCss(graph, route.files)) {
      const list = routes.get(file) ?? []
      list.push(route.pattern)
      routes.set(file, list)
    }
  }
  const bytes: Record<string, number> = {}
  const bundles: CssOutput[] = []
  return {
    bundles,
    brotli: { shared: 0, routes: bytes },
    split: !!shared,
    threshold,
    routeCount: sources.routes.length,
    sheets: order.map((file) => {
      const reason = !shared
        ? 'single'
        : first.includes(file)
          ? 'app'
          : layouts.has(file)
            ? 'root layout'
            : forced.has(file)
              ? 'boundary or loading'
              : common.has(file)
                ? 'coverage'
                : 'route'
      return {
        file: relative(root, file).split('\\').join('/'),
        reason,
        routes: routes.get(file) ?? [],
      }
    }),
  }
}

/** Local diagnostics for --report files. Keep HTML, props, URL queries and inline script contents out. */
export class LoadingReport {
  css?: ReturnType<typeof cssCoverage>
  readonly chunks = new Map<string, Chunk>()
  readonly profiles: ReturnType<typeof profile>[] = []
  readonly documents: {
    path: string
    pattern?: string
    profile: number
    images: Alternatives[]
    preloads: string[]
    unmeasured: string[]
  }[] = []
  readonly #keys = new Map<string, number>()

  /** Store each emitted chunk and its import edges once, across all pages. */
  scripts(graph: Graph, sizes: readonly { file: string; brotli: number }[]) {
    for (const size of sizes) {
      const file = `/${size.file.split('\\').join('/')}`
      const imports = graph.direct.get(file) ?? []
      const dynamic = (graph.all.get(file) ?? []).filter((child) => !imports.includes(child))
      this.chunks.set(file, { file, brotli: size.brotli, imports, dynamic })
    }
  }

  /** Variants with the same emitted roots and route share a breakdown. */
  document(
    path: string,
    pattern: string | undefined,
    entries: DocumentScripts,
    inventory: readonly string[],
    images: Alternatives[],
    preloads: Set<string>,
  ) {
    const roots = Object.values(entries).map((files) => [...files])
    const key = JSON.stringify([pattern, roots])
    const index = this.#keys.get(key) ?? this.profiles.length
    if (index === this.profiles.length) {
      this.profiles.push(profile(entries, inventory, this.chunks))
      this.#keys.set(key, index)
    }
    const unmeasured = [...new Set(roots.flat())].filter((file) => !this.chunks.has(file))
    this.documents.push({
      path,
      ...(pattern ? { pattern } : {}),
      profile: index,
      images,
      preloads: [...preloads],
      unmeasured,
    })
    const result = this.profiles[index]
    if (!result) return ''
    const css = this.css?.brotli
    const kib = (bytes: number) => (bytes / 1024).toFixed(2)
    return (
      'initial ' +
      kib(result.immediate.brotli + result.load.brotli) +
      ' KiB · ' +
      Object.entries(result)
        .map(([name, group]) => `${name} ${kib(group.brotli)}`)
        .join(' · ') +
      (css && pattern ? ` · CSS ${kib(css.shared + (css.routes[pattern] ?? 0))} KiB` : '') +
      (unmeasured.length ? ` · unmeasured ${unmeasured.length}` : '')
    )
  }

  /** Write outside the deployment directory. */
  write(workDir: string) {
    mkdirSync(workDir, { recursive: true })
    writeFileSync(
      join(workDir, 'loading.json'),
      JSON.stringify({
        version: 1,
        chunks: [...this.chunks.values()],
        profiles: this.profiles,
        documents: this.documents,
        css: this.css,
      }),
    )
  }
}
