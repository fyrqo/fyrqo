import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { realPath, within } from '#config/fs'

const here = realPath(import.meta.dir)

/** The module `fyrqo/server-only` resolves to: importing it is the mark. */
const MARKER = join(here, 'server-only.ts')
/** Fyrqo's server entry points: `fyrqo/server`, `fyrqo/openapi` and the adapters. */
const SERVER_ENTRIES = new Set([join(here, 'server.ts'), join(here, 'openapi.ts')])
const ADAPTERS = join(here, '..', 'adapters') + sep

/** `x.server.ts`, `x.server.tsx` and `x.server.duo`, also with the query that an import can have (`x.server.ts?v=2`). */
const SERVER_FILE = /\.server\.(?:tsx?|duo)(?:[?#].*)?$/s
/** `node:fs`, `bun:sqlite`, `bun`: what only a server runtime has. */
const BUILT_IN = /^(?:node:|bun(?::|$))/

export interface ServerOnlyOptions {
  /** The project root: messages name files relative to it. */
  root: string
  /** Folders whose modules are server-only (absolute paths). */
  dirs: readonly string[]
  /** What the metafile's paths are relative to. Default: the working directory, as Bun writes them. */
  cwd?: string
  /** What the first modules of the chains are. Default: `island`. */
  label?: string
}

/** The root and the folders as Bun names modules: by their real paths. */
export const realOptions = ({ root, dirs }: ServerOnlyOptions): ServerOnlyOptions => ({
  root: realPath(root),
  dirs: dirs.map(realPath),
})

/** A server-only module the browser build reaches. */
export interface ServerOnlyReach {
  /** The module (or built-in), as the message names it. */
  target: string
  /** What makes it server-only, when its name does not say so. */
  why?: string
  /** From the island to the target, one module per step. */
  chain: string[]
}

/** Inside `dir`, not `dir` itself. */
const inside = (dir: string, file: string): boolean =>
  relative(dir, file) !== '' && within(dir, file)

/** A file as messages show it: relative to the root, or from its package's name in `node_modules`. */
export function display(root: string, file: string): string {
  const marker = `${sep}node_modules${sep}`
  const at = file.lastIndexOf(marker)
  const shown = at >= 0 ? file.slice(at + marker.length) : relative(root, file)
  return shown.split(sep).join('/')
}

/** What makes the module at `file` server-only by its name or its folder: `''` when the name says it, or `undefined`. */
export function serverOnlyFile(file: string, options: ServerOnlyOptions): string | undefined {
  if (SERVER_FILE.test(file)) return ''
  const dir = options.dirs.find((d) => inside(d, file))
  if (dir !== undefined) return `it is in ${display(options.root, dir)}/`
  if (SERVER_ENTRIES.has(file) || file.startsWith(ADAPTERS)) return 'a Fyrqo server entry point'
  return undefined
}

/** The modules a build's `entry` (absolute) imports itself: where chains start when the entry is a generated file. */
export function importsOf(metafile: BuildMetafile, entry: string): string[] {
  const cwd = process.cwd()
  const key = Object.keys(metafile.inputs).find((k) => resolve(cwd, k) === entry)
  return (key ? (metafile.inputs[key]?.imports ?? []) : [])
    .filter((i) => !i.external)
    .map((i) => resolve(cwd, i.path))
}

type Imports = BuildMetafile['inputs'][string]['imports']

/**
 * What the module at `file` imports, when all it does is export other modules. Bun leaves such a file (`export * from`)
 * of a package without side effects out of a metafile, and with it the way to them.
 */
function reexports(file: string): Imports {
  try {
    const { body } = parseSync(file, readFileSync(file, 'utf8')).program
    const sources = body.flatMap((s) => (s.type === 'ExportAllDeclaration' ? s.source.value : []))
    if (sources.length < body.length) return []
    return sources.map((source) => ({
      path: Bun.resolveSync(source, dirname(file)),
      kind: 'import-statement',
    }))
  } catch {
    // Not a module.
    return []
  }
}

/** How `importReaches` walks a graph: what stops it, and how it names what it found. */
export interface ReachOptions {
  /** The project root: messages name files relative to it. */
  root: string
  /** What the metafile's paths are relative to. Default: the working directory, as Bun writes them. */
  cwd?: string
  /** After the first module of a chain: `island`. */
  label?: string
  /** Why the module at `file` (absolute, real) is to be reported, or `undefined` to walk on through it. */
  why: (
    file: string,
    imports: readonly { path: string; external?: boolean }[],
  ) => string | undefined
  /** Why an import, as written, of a built-in (`node:fs`) is to be reported, or `undefined`. */
  builtIn?: (written: string) => string | undefined
  /** How a reported module is named, given how it was imported; `undefined`: by its file. */
  named?: (file: string, written: string) => string | undefined
}

/**
 * Walks a build's import graph from `entries` (absolute paths) and returns each module `why` reports, once, with
 * the shortest chain to it. The walk stops at a reported module: what that one imports is its own business.
 */
export function importReaches(
  metafile: BuildMetafile,
  entries: readonly string[],
  options: ReachOptions,
): ServerOnlyReach[] {
  const cwd = options.cwd ?? process.cwd()
  const file = (key: string): string => resolve(cwd, key)
  const root = realPath(options.root)
  const label = options.label === undefined ? '' : ` (${options.label})`
  const keys = new Map(Object.keys(metafile.inputs).map((key) => [file(key), key]))
  const name = (key: string): string => (BUILT_IN.test(key) ? key : display(root, file(key)))
  /** What the files import that Bun left out. */
  const left = new Map<string, Imports>()
  const imports = (key: string): Imports => {
    const known = metafile.inputs[key]?.imports ?? left.get(key)
    if (known) return known
    const found = reexports(file(key)).map((i) => ({ ...i, path: keys.get(i.path) ?? i.path }))
    left.set(key, found)
    return found
  }
  /** What makes a module of the graph reported, or `undefined`. */
  const why = (key: string): string | undefined => options.why(file(key), imports(key))
  // Breadth first from all entries at once: the first way into a module is a shortest one.
  const parent = new Map<string, string | undefined>()
  const queue: string[] = []
  const chainTo = (key: string): string[] => {
    const chain: string[] = []
    for (let at: string | undefined = key; at !== undefined; at = parent.get(at))
      chain.unshift(name(at))
    if (chain[0] !== undefined) chain[0] += label
    return chain
  }
  const found = new Map<string, ServerOnlyReach>()
  const reach = (target: string, reason: string, chain: string[]): void => {
    if (!found.has(target)) found.set(target, { target, ...(reason ? { why: reason } : {}), chain })
  }
  /** Reaches `key` from `from` (an entry has none): reported when `why` says so, walked otherwise. */
  const visit = (key: string, from: string | undefined, written: string): void => {
    if (parent.has(key)) return
    const reason = why(key)
    if (reason === undefined) {
      parent.set(key, from)
      queue.push(key)
      return
    }
    const target = options.named?.(file(key), written) ?? name(key)
    reach(target, reason, from === undefined ? [`${target}${label}`] : [...chainTo(from), target])
  }
  for (const entry of entries) {
    const key = keys.get(entry)
    if (key !== undefined) visit(key, undefined, name(key))
  }
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i]
    if (key === undefined) continue
    for (const imp of imports(key)) {
      // As the code wrote it: `path` for a built-in Bun leaves alone, `original` for one it resolved.
      const written = imp.original ?? imp.path
      if (BUILT_IN.test(written)) {
        const reason = options.builtIn?.(written)
        if (reason !== undefined) reach(written, reason, [...chainTo(key), written])
        continue
      }
      // An `import()` of a bundled module points at its output chunk; `entryPoint` is the module.
      const child = imp.entryPoint ?? (imp.external ? undefined : imp.path)
      if (child !== undefined && (child in metafile.inputs || imports(child).length > 0))
        visit(child, key, written)
    }
  }
  return [...found.values()]
}

/**
 * Walks the browser build's import graph from every island (`entries`, absolute paths) and returns each
 * server-only module it reaches, once, with the shortest chain to it. The walk stops at a server-only module:
 * what that one imports is its own business.
 */
export function serverOnlyReaches(
  metafile: BuildMetafile,
  entries: readonly string[],
  options: ServerOnlyOptions,
): ServerOnlyReach[] {
  const cwd = options.cwd ?? process.cwd()
  const real = realOptions(options)
  return importReaches(metafile, entries, {
    root: options.root,
    cwd,
    label: options.label ?? 'island',
    why: (file, imports) =>
      imports.some((imp) => !imp.external && resolve(cwd, imp.path) === MARKER)
        ? 'it imports fyrqo/server-only'
        : serverOnlyFile(file, real),
    builtIn: (written) => (written.startsWith('bun:') ? 'a Bun built-in' : 'a Node built-in'),
    // A Fyrqo entry point is named as the app imports it (`fyrqo/server`), not by its file.
    named: (file, written) =>
      SERVER_ENTRIES.has(file) || file.startsWith(ADAPTERS) ? written : undefined,
  })
}

/** The build error for the server-only modules the browser build reaches: each with its import chain, and the fix. */
export function serverOnlyMessage(reaches: readonly ServerOnlyReach[]): string {
  return reaches
    .map(
      (
        r,
      ) => `✖ ${r.target} is server-only${r.why ? ` (${r.why})` : ''}, but the browser build reaches it:
    ${r.chain.join('\n    → ')}
  Load the data in the page's loader and pass what the island needs as props, or fetch it from an endpoint.`,
    )
    .join('\n\n')
}

/**
 * `bun:` imports stay unresolved in the browser build, so the build gets as far as its import graph and the
 * error is ours, with the chain, instead of the bundler's "could not resolve". (`node:` ones Bun stubs itself.)
 */
export function builtinGuard(): BunPlugin {
  return {
    name: 'fyrqo:built-ins',
    setup(build) {
      build.onResolve({ filter: /^bun:/ }, (args) => ({ path: args.path, external: true }))
    },
  }
}

/**
 * `fyrqo/test` is for test files (RFC 0024): the app's own modules, which the builds bundle, can't import it, so
 * test helpers (and happy-dom) never ship. Its import fails the server build with the importing file.
 */
export function testKitGuard(root: string): BunPlugin {
  return {
    name: 'fyrqo:test-kit',
    setup(build) {
      build.onResolve({ filter: /^fyrqo\/test(\/.*)?$/ }, (args) => {
        throw new Error(
          `[fyrqo] ${display(root, args.importer)} imports ${args.path}, which is for test files only: move what it uses into the test, or into a module of the app that both import`,
        )
      })
    },
  }
}
