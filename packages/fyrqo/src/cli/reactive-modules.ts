/**
 * Follows the hooks an app's components import, so `useCart()` around a store makes its component an island and
 * `useTexts()` that looks up a label does not (`#compiler`'s reactive-imports.ts, given the app's files).
 */
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  type HookCall,
  type ModuleOutline,
  moduleOutline,
  type ReactiveLookup,
  reactiveImports,
} from '#compiler'
import { moduleResolver, once, type ResolverOptions } from './module-resolver.ts'

/** Each module as it was last read: one parse per change for both bundles, every rebuild and the Rust scan. */
const parsed = new Map<string, { source: string; outline: ModuleOutline | undefined }>()

function outlineOf(file: string): ModuleOutline | undefined {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return undefined
  let source: string
  try {
    source = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const known = parsed.get(file)
  if (known?.source === source) return known.outline
  const outline = moduleOutline(file, source)
  parsed.set(file, { source, outline })
  return outline
}

/**
 * Says whether an imported hook uses reactive state. Make one per build and give it to every part of that build: it
 * reads each module once, so the server, the browser and the Rust scan get the same answer.
 */
export function reactiveModules(
  options?: ResolverOptions & { onRead?: (file: string) => void },
): ReactiveLookup {
  const find = moduleResolver(options)
  const folders = once((dir) => once((source) => find(source, dir)))
  return reactiveImports({
    resolve: (source, importer) => folders(dirname(importer))(source),
    read: once((file) => {
      options?.onRead?.(file)
      return outlineOf(file)
    }),
  })
}

/** An imported hook that decides what its component is, in the module `file` (relative to the project). */
export interface HookUse extends HookCall {
  file: string
}

/** What the build says about an island that only a hook makes one. */
export const hookNote = ({ file, component, hook }: HookUse): string =>
  `island by hook: ${file} · ${component} calls ${hook}()`

/** What to tell the author of a component that calls a hook and is no island: the reason and the way out. */
export function hookIssue(use: HookUse): { message: string; fix: string } {
  const { file, component, hook, reactive } = use
  const why = reactive
    ? 'uses signals or a store, but an imported function makes no route file an island'
    : 'Fyrqo could not read to see if it uses signals or a store'
  return {
    message: `${file}: ${component} calls ${hook}(), which ${why}. Outside an island, ${component} stays server HTML and does not change in the browser.`,
    fix: `If it must, add 'use island' to ${component}: its props are then sent to the browser (for a page or layout, everything its loader returns).`,
  }
}

/**
 * Warns about the hooks that make no island and returns the others, sorted. `told` is what the last build of a dev
 * session said: a warning comes again only after it was gone.
 */
export function reportHooks(uses: HookUse[], told = new Set<string>()): HookUse[] {
  uses.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const said = new Set(told)
  told.clear()
  for (const use of uses) {
    if (use.island) continue
    const { message, fix } = hookIssue(use)
    const text = `${message} ${fix}`
    if (!said.has(text) && !told.has(text)) console.warn(`  [fyrqo] ${text}`)
    told.add(text)
  }
  return uses.filter((use) => use.island)
}
