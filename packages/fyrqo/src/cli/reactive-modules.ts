/**
 * Follows the hooks an app's components import, so `useCart()` around a store makes its component an island and
 * `useTexts()` that looks up a label does not (`#compiler`'s reactive-imports.ts, given the app's files).
 */
import { readFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import {
  findExport,
  type HookCall,
  type ModuleFiles,
  type ModuleOutline,
  moduleOutline,
  ownName,
  type ReactiveLookup,
  reactiveImports,
  receivers,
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

/** The app's modules as they are now. Each is found and read once: make new ones when a file has changed. */
export function appModules(options?: ResolverOptions): ModuleFiles {
  const find = moduleResolver(options)
  const folders = once((dir) => once((source) => find(source, dir)))
  return {
    resolve: (source, importer) => folders(dirname(importer))(source),
    read: once(outlineOf),
  }
}

/**
 * Says whether an imported hook uses reactive state. Make one per build and give it to every part of that build, so the
 * server, the browser and the Rust scan get the same answer.
 */
export const reactiveModules = (files: ModuleFiles = appModules()): ReactiveLookup =>
  reactiveImports(files)

/** An imported hook that decides what its component is, in the module `file` (relative to the project). */
export interface HookUse extends HookCall {
  file: string
}

/** What to tell an author: what happens, and what to do about it. */
interface HookIssue {
  message: string
  fix: string
}

const nameIn = (use: HookUse): string =>
  use.component === 'default' ? 'the default export' : use.component

/** What the build says about an island that only a hook makes one. */
export const hookNote = (use: HookUse): string =>
  `island by hook: ${use.file} · ${nameIn(use)} calls ${use.hook}(): its props are in the HTML`

/** What to tell the author of a component that calls a hook and is no island: the reason and the way out. */
function hookIssue(use: HookUse): HookIssue {
  const { file, hook, reactive } = use
  const component = nameIn(use)
  const why = reactive
    ? 'uses signals or a store, but an imported function makes no route file an island'
    : 'Fyrqo could not read to see if it uses signals or a store'
  return {
    message: `${file}: ${component} calls ${hook}(), which ${why}. Outside an island, ${component} stays server HTML and does not change in the browser.`,
    fix: `If it must, add 'use island' to ${component}: its props are then sent to the browser (for a page or layout, everything its loader returns).`,
  }
}

/** What a build found out about hooks. */
export interface HooksFound {
  uses: HookUse[]
  /** The islands of each module, whatever makes them one. */
  islands: { file: string; names: readonly string[] }[]
  /** The route files whose default export can be a component of another file, or gives its props to others. */
  passing: string[]
  files: ModuleFiles
  root: string
}

/**
 * What to tell the author about the hooks of an app: the components that stay server HTML, and the pages and layouts
 * whose loader data is all in the HTML, because their component is another file's island and only a hook makes it one.
 */
export function hookIssues({ uses, islands, passing, files, root }: HooksFound): HookIssue[] {
  const byHook = new Map<string, HookUse>()
  for (const use of uses) if (use.island) byHook.set(`${use.file} ${use.component}`, use)
  const known = new Set(
    islands.flatMap(({ file, names }) => names.map((name) => `${file} ${ownName(name)}`)),
  )
  const id = (file: string, name: string): string =>
    `${relative(root, file).split('\\').join('/')} ${name}`
  const isIsland = (file: string, name: string): boolean => known.has(id(file, name))
  const loaded = (route: string): HookIssue[] => {
    const outline = files.read(route)
    if (byHook.size === 0 || outline?.clientOnly) return []
    const found = receivers(files, route, isIsland).flatMap((to) => {
      const use = byHook.get(id(to.file, to.name))
      return use ? [{ ...to, use }] : []
    })
    // A loader counts wherever it comes from, also from a package that cannot be read.
    if (!outline?.exports.has('loader') && !findExport(files, route, 'loader')) return []
    return found.map(({ how, by, use }) => {
      const component = nameIn(use)
      const [is, sent] = {
        same: ['is', 'Everything the loader returns'],
        props: ['gives all of its props to', 'Everything the loader returns'],
        call: [
          `calls ${by ? `${by}()` : 'a function'} with`,
          `What ${by ? `${by}()` : 'that function'} passes on of the loader's data`,
        ],
      }[how]
      return {
        message: `${id(route, '').trim()}: its default export ${is} ${component} of ${use.file}, an island because it calls ${use.hook}(). ${sent} is in the page's HTML.`,
        fix: `Return only what the page shows, or move the interactive part into a smaller component. If this is meant, add 'use island' to ${component} in ${use.file}, and this warning is gone.`,
      }
    })
  }
  return [
    ...uses.filter((use) => !use.island).map(hookIssue),
    ...[...passing].sort().flatMap(loaded),
  ]
}

/**
 * Warns about the hooks of a build and returns the islands they make, sorted. `told` is what the last build of a dev
 * session said: a warning comes again only after it was gone.
 */
export function reportHooks(found: HooksFound, told = new Set<string>()): HookUse[] {
  found.uses.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const said = new Set(told)
  told.clear()
  for (const { message, fix } of hookIssues(found)) {
    const text = `${message} ${fix}`
    if (!said.has(text) && !told.has(text)) console.warn(`  [fyrqo] ${text}`)
    told.add(text)
  }
  // A server can be bundled more than once, and each time says what it found.
  const islands = found.uses.filter((use) => use.island).map((use) => [hookNote(use), use] as const)
  return [...new Map(islands).values()]
}
