import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { CssSources, cssReach } from './css-split.ts'
import { type clientImports, reach } from './inventory.ts'
import type { IslandEntry } from './island-report.ts'
import type { PublicAssetEntry } from './public-assets.ts'

type Graph = ReturnType<typeof clientImports>
type Entry = 'immediate' | 'load' | 'idle' | 'visible' | 'interaction'
export type DocumentScripts = Record<Entry, Set<string>>
export type Alternatives = { kind: 'picture' | 'image' | 'preload'; candidates: string[] }
type Chunk = {
  file: string
  kind: 'javascript' | 'catalog'
  locale?: string
  bytes?: number
  brotli: number
  imports: string[]
  dynamic: string[]
}

/** A breadth-first walk gives the earliest round each module could be discovered from HTML.
 * Keep one predecessor per URL, even across cycles and overlapping entries. */
function initialRequests(entries: DocumentScripts, chunks: Map<string, Chunk>, hints: Set<string>) {
  const roots = new Set([...entries.immediate, ...entries.load])
  function trace() {
    const paths = new Map<string, { depth: number; from?: string }>()
    for (const root of roots) if (chunks.has(root)) paths.set(root, { depth: 1 })
    for (const [file, path] of paths)
      for (const child of chunks.get(file)?.imports ?? [])
        if (!paths.has(child) && chunks.has(child))
          paths.set(child, { depth: path.depth + 1, from: file })
    return paths
  }
  const paths = trace()
  const before = roots.size
  // Hints can shorten an initial chain. A preload of a deferred file never makes it
  // part of this group. Keep it visible in the document's own preload list instead.
  for (const hint of hints) if (paths.has(hint)) roots.add(hint)
  const hinted = before === roots.size ? paths : trace()
  let depth = 0
  let requestDepth = 0
  let bytes = 0
  let brotli = 0
  const files = []
  for (const [file, path] of paths) {
    const chunk = chunks.get(file)
    if (!chunk) continue
    const request = hinted.get(file) ?? path
    depth = Math.max(depth, path.depth)
    requestDepth = Math.max(requestDepth, request.depth)
    bytes += chunk.bytes ?? 0
    brotli += chunk.brotli
    files.push({
      file,
      ...path,
      requestDepth: request.depth,
      ...(request.from ? { requestFrom: request.from } : {}),
      bytes: chunk.bytes,
      brotli: chunk.brotli,
    })
  }
  return { depth, requestDepth, bytes, brotli, files }
}

/** Walk static edges first. One predecessor per chunk gives a path even through cycles and shared code. */
function profile(
  entries: DocumentScripts,
  inventory: readonly string[],
  chunks: Map<string, Chunk>,
  hints?: Set<string>,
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
  const initial = hints ? initialRequests(entries, chunks, hints) : undefined
  return { immediate, load, idle, visible, interaction, dynamic, inventoryOnly, initial }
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
  reach: ReturnType<typeof cssReach>,
  order: string[],
  first: string[],
  shared: readonly string[] | undefined,
  threshold: number,
) {
  const forced = new Set(reach(sources.everywhere))
  const layouts = new Set(reach(sources.root))
  const common = new Set(shared)
  const routes = new Map<string, string[]>()
  for (const route of sources.routes) {
    for (const file of reach(route.files)) {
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
  readonly publicAssets: PublicAssetEntry[] | undefined
  css?: ReturnType<typeof cssCoverage>
  islands?: IslandEntry[]
  readonly elements = new Map<
    string,
    {
      url: string
      tags: { tag: string; when: string; owner?: string }[]
      bootstrapBrotli?: number
      dynamicBrotli?: number
    }
  >()
  readonly chunks = new Map<string, Chunk>()
  readonly profiles: ReturnType<typeof profile>[] = []
  readonly documents: {
    path: string
    pattern?: string
    profile: number
    images: Alternatives[]
    preloads: string[]
    unmeasured: string[]
    visit: { initialBrotli: number; reachableBrotli: number; catalogBrotli: number }
  }[] = []
  readonly #keys = new Map<string, number>()
  readonly maps: { file: string; bytes: number; private: boolean }[] = []
  readonly #catalogs = new Map<string, string>()

  constructor(collectFiles = true) {
    // Route budgets use the loading graph without walking the public tree.
    if (collectFiles) this.publicAssets = []
  }

  /** Catalog code is measured only for a files report, separate from executable JS budgets. */
  catalog(file: string, code: string, locale: string) {
    this.chunks.set(file, {
      file,
      kind: 'catalog',
      locale,
      bytes: Buffer.byteLength(code),
      brotli: 0,
      imports: [],
      dynamic: [],
    })
    this.#catalogs.set(file, code)
  }

  /** Use the production compression cache and release each string after measuring it. */
  async measureCatalogs(measure: (code: string) => Promise<number>) {
    for (const [file, code] of this.#catalogs) {
      const chunk = this.chunks.get(file)
      if (chunk) chunk.brotli = await measure(code)
      this.#catalogs.delete(file)
    }
  }

  /** Store each emitted chunk and its import edges once, across all pages. */
  scripts(graph: Graph, sizes: readonly { file: string; bytes?: number; brotli: number }[]) {
    for (const size of sizes) {
      const file = `/${size.file.split('\\').join('/')}`
      const imports = graph.direct.get(file) ?? []
      const dynamic = (graph.all.get(file) ?? []).filter((child) => !imports.includes(child))
      this.chunks.set(file, { ...size, file, kind: 'javascript', imports, dynamic })
    }
    // Registration is an overlapping view of the same chunks, never added to the page budget.
    for (const registration of this.elements.values()) {
      const { url } = registration
      const initial = reach([url], graph.direct)
      let bootstrap = 0
      let later = 0
      for (const file of reach([url], graph.all)) {
        const bytes = this.chunks.get(file)?.brotli ?? 0
        if (initial.has(file)) bootstrap += bytes
        else later += bytes
      }
      registration.bootstrapBrotli = bootstrap
      registration.dynamicBrotli = later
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
    const hints = this.publicAssets ? preloads : undefined
    const key = JSON.stringify([pattern, roots, hints ? [...hints] : undefined])
    const index = this.#keys.get(key) ?? this.profiles.length
    if (index === this.profiles.length) {
      this.profiles.push(profile(entries, inventory, this.chunks, hints))
      this.#keys.set(key, index)
    }
    const unmeasured = [...new Set(roots.flat())].filter((file) => !this.chunks.has(file))
    const result = this.profiles[index]
    if (!result) return ''
    const groups = [
      result.immediate,
      result.load,
      result.visible,
      result.idle,
      result.interaction,
      result.dynamic,
    ]
    const visit = {
      initialBrotli: result.immediate.brotli + result.load.brotli,
      reachableBrotli: 0,
      catalogBrotli: 0,
    }
    for (const group of groups) {
      visit.reachableBrotli += group.brotli
      for (const ref of group.files) {
        const chunk = this.chunks.get(ref.file)
        if (chunk?.kind === 'catalog') visit.catalogBrotli += chunk.brotli
      }
    }
    this.documents.push({
      visit,
      path,
      ...(pattern ? { pattern } : {}),
      profile: index,
      images,
      preloads: [...preloads],
      unmeasured,
    })

    const elements = pattern && this.elements.get(pattern)
    const css = this.css?.brotli
    const kib = (bytes: number) => (bytes / 1024).toFixed(2)
    const { initial, ...phases } = result
    return (
      'initial ' +
      kib(visit.initialBrotli) +
      ' KiB · ' +
      (initial
        ? `request depth ${initial.requestDepth} (static ${initial.depth}, ${kib(initial.bytes)} KiB raw) · `
        : '') +
      Object.entries(phases)
        .map(([name, group]) => `${name} ${kib(group.brotli)}`)
        .join(' · ') +
      (css && pattern ? ` · CSS ${kib(css.shared + (css.routes[pattern] ?? 0))} KiB` : '') +
      (elements
        ? ` · ${elements.tags.length} elements · registration ${kib(elements.bootstrapBrotli ?? 0)} KiB + up to ${kib(elements.dynamicBrotli ?? 0)} KiB dynamic`
        : '') +
      (unmeasured.length ? ` · unmeasured ${unmeasured.length}` : '')
    )
  }

  /** Write outside the deployment directory. */
  write(workDir: string, sourcemap: boolean | 'hidden') {
    const totals = { javascriptBrotli: 0, catalogBrotli: 0, mapBytes: 0 }
    for (const chunk of this.chunks.values()) {
      if (chunk.kind === 'catalog') totals.catalogBrotli += chunk.brotli
      else totals.javascriptBrotli += chunk.brotli
    }
    for (const map of this.maps) totals.mapBytes += map.bytes
    mkdirSync(workDir, { recursive: true })
    writeFileSync(
      join(workDir, 'loading.json'),
      JSON.stringify({
        version: 1,
        mapPolicy: {
          javascript: sourcemap === true ? 'linked' : sourcemap === false ? 'disabled' : 'hidden',
          catalog: 'generated',
        },
        chunks: [...this.chunks.values()],
        maps: this.maps,
        publicAssets: this.publicAssets,
        totals,
        profiles: this.profiles,
        elements: Object.fromEntries(this.elements),
        islands: this.islands,
        documents: this.documents,
        css: this.css,
      }),
    )
  }
}
