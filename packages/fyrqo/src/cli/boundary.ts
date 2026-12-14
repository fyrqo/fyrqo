import { join, relative, resolve, sep } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { realPath, within } from '#config/fs'

const here = realPath(import.meta.dir)

/** The module `fyrqo/server-only` resolves to: importing it is the mark. */
const MARKER = join(here, 'server-only.ts')
/** Fyrqo's server entry points: `fyrqo/server`, `fyrqo/openapi` and the adapters. */
const SERVER_ENTRIES = new Set([join(here, 'server.ts'), join(here, 'openapi.ts')])
const ADAPTERS = join(here, '..', 'adapters') + sep

/** `x.server.ts` and `x.server.tsx`. */
const SERVER_FILE = /\.server\.tsx?$/
/** `node:fs`, `bun:sqlite`: what only a server runtime has. */
const BUILT_IN = /^(node|bun):/

export interface ServerOnlyOptions {
  /** The project root: messages name files relative to it. */
  root: string
  /** Folders whose modules are server-only (absolute paths). */
  dirs: readonly string[]
  /** What the metafile's paths are relative to. Default: the working directory, as Bun writes them. */
  cwd?: string
}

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
function display(root: string, file: string): string {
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
  const file = (key: string): string => resolve(cwd, key)
  // Bun names modules by their real path: the root and the folders are compared as real paths too.
  const real: ServerOnlyOptions = {
    root: realPath(options.root),
    dirs: options.dirs.map(realPath),
  }
  const keys = new Map(Object.keys(metafile.inputs).map((key) => [file(key), key]))
  const name = (key: string): string => (BUILT_IN.test(key) ? key : display(real.root, file(key)))
  /** What makes a module of the graph server-only, or `undefined`. */
  const why = (key: string): string | undefined => {
    const imports = metafile.inputs[key]?.imports ?? []
    if (imports.some((imp) => !imp.external && file(imp.path) === MARKER))
      return 'it imports fyrqo/server-only'
    return serverOnlyFile(file(key), real)
  }
  // Breadth first from all islands at once: the first way into a module is a shortest one.
  const parent = new Map<string, string | undefined>()
  const queue: string[] = []
  const chainTo = (key: string): string[] => {
    const chain: string[] = []
    for (let at: string | undefined = key; at !== undefined; at = parent.get(at))
      chain.unshift(name(at))
    if (chain[0] !== undefined) chain[0] = `${chain[0]} (island)`
    return chain
  }
  const found = new Map<string, ServerOnlyReach>()
  const reach = (target: string, reason: string, chain: string[]): void => {
    if (!found.has(target)) found.set(target, { target, ...(reason ? { why: reason } : {}), chain })
  }
  /** Reaches `key` from `from` (an island has none): reported when server-only, walked otherwise. */
  const visit = (key: string, from: string | undefined, written: string): void => {
    if (parent.has(key)) return
    const reason = why(key)
    if (reason === undefined) {
      parent.set(key, from)
      queue.push(key)
      return
    }
    // A Fyrqo entry point is named as the app imports it (`fyrqo/server`), not by its file.
    const path = file(key)
    const target = SERVER_ENTRIES.has(path) || path.startsWith(ADAPTERS) ? written : name(key)
    reach(target, reason, from === undefined ? [`${target} (island)`] : [...chainTo(from), target])
  }
  for (const entry of entries) {
    const key = keys.get(entry)
    if (key !== undefined) visit(key, undefined, name(key))
  }
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i]
    if (key === undefined) continue
    for (const imp of metafile.inputs[key]?.imports ?? []) {
      // As the code wrote it: `path` for a built-in Bun leaves alone, `original` for one it resolved.
      const written = imp.original ?? imp.path
      if (BUILT_IN.test(written)) {
        const reason = written.startsWith('bun:') ? 'a Bun built-in' : 'a Node built-in'
        reach(written, reason, [...chainTo(key), written])
        continue
      }
      // An `import()` of a bundled module points at its output chunk; `entryPoint` is the module.
      const child = imp.entryPoint ?? (imp.external ? undefined : imp.path)
      if (child !== undefined && child in metafile.inputs) visit(child, key, written)
    }
  }
  return [...found.values()]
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
