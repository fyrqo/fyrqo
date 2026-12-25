/**
 * npm packages that a server bundle cannot hold: those with a native part, and those that read files next to their
 * own code. In a bundle that code looks for the files beside the bundle, or where they were on this machine. Such a
 * package stays an import, and is copied with all it needs into `node_modules` next to the server, so the output
 * starts on its own. An app without one gets the bundle it always had.
 */
import { cpSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { BuildConfig, BuildOutput, BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { bundleForHost, exactly } from '#adapters/utils/host'
import { isRecord } from '#config/guards'
import type { Adapter, ResolvedConfig } from './config.ts'
import { type BuildInputs, builtInputs } from './dev-packages.ts'
import { isNative } from './runtimes.ts'
import { resolvePackage } from './sbom.ts'

/** What the end of a build says about these packages. */
export interface ServerPackages {
  /** The ones copied, by name, without those that only they need. */
  copied: string[]
  /** The folders that all of them came from, with those that only they need. */
  folders: string[]
  bytes: number
  /** One of the copies was made for this kind of machine. */
  native: boolean
  /** The ones in the bundle that read files which are not in the output: linked, or with parts that need the build. */
  left: string[]
}

/** The folders of installed packages, by a name or a place. */
type Installed = Map<string, string>

/** The folder of the installed package a file belongs to. */
const packageDir = (file: string): string | undefined =>
  /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/.exec(file)?.[0]
/** The package an import names: none for a path, or for an entry of a package's own `imports`. */
const packageName = (specifier = ''): string | undefined =>
  /^(?:\.{0,2}(?:\/|$)|#)/.test(specifier) ? undefined : /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0]
/** Fyrqo itself: always a part of the bundle. */
const framework = join(import.meta.dir, '../..')
const code = /\.(?:[cm]?[jt]sx?|node)$/

function manifest(dir: string): Record<string, unknown> {
  const file = join(dir, 'package.json')
  const json: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  return isRecord(json) ? json : {}
}

/** The nearest folder with a package.json, unless it is Fyrqo's or the app's: a package linked from elsewhere. */
function linkedDir(from: string, root: string): string | undefined {
  let dir = from
  while (!existsSync(join(dir, 'package.json'))) {
    if (dir === dirname(dir)) return undefined
    dir = dirname(dir)
  }
  const app = relative(dir, root)
  const own = !app.startsWith('..') && !isAbsolute(app)
  return own || dir === framework ? undefined : dir
}

/** A package's name: that of its folder in `node_modules` (an alias in package.json changes it), or its own. */
function nameOf(dir: string): string {
  if (packageDir(dir)) return dir.replace(/^.*[\\/]node_modules[\\/]/, '').replaceAll('\\', '/')
  const { name } = manifest(dir)
  return typeof name === 'string' ? name : dir
}

const keys = (value: unknown): string[] => (isRecord(value) ? Object.keys(value) : [])

/** Installed on one kind of machine only. */
const forPlatform = (dir: string): boolean => {
  const { os, cpu } = manifest(dir)
  return !!(os ?? cpu)
}

function hasNativePart(dir: string): boolean {
  // What `bindings`, `node-gyp-build` and `node-pre-gyp` load, by a path they put together.
  if (['binding.gyp', 'prebuilds'].some((name) => existsSync(join(dir, name)))) return true
  return keys(manifest(dir).optionalDependencies).some((name) => {
    const at = resolvePackage(name, dir)
    return !!at && forPlatform(at)
  })
}

/** `require('./' + name)`, also as a template or with `import()`: no bundler can follow it. */
const PUT_TOGETHER = /\b(?:require|import)\(\s*(?:`\.\.?\/[^`]*\$\{|(["'])\.\.?\/[^"'\n]*\1\s*\+)/
/** As the last argument after others, `__dirname` is not the start of a path: it shortens a stack trace. */
const OWN_PATH = /(?<!,\s*)\b__dirname\b|\b__dirname\b(?!\s*\))|[({,]\s*__filename\b/
const OWN_URL = /^\s*\.\s*(?:url|dir|dirname|path|file|filename|resolve|require)\b/

/** Whether the code in `file` uses the place it is at. `written` finds a path in what Bun made of the code. */
function usesOwnPlace(file: string, written: (path: string) => boolean): boolean {
  const text = readFileSync(file, 'utf8')
  if (PUT_TOGETHER.test(text)) return true
  // For `__dirname` and `__filename` in code, Bun writes the path on this machine. In a string they are just text.
  if (OWN_PATH.test(text) && (written(dirname(file)) || written(file))) return true
  return (
    text.includes('import.meta') &&
    parseSync(file, text).module.importMetas.some(({ end }) =>
      OWN_URL.test(text.slice(end, end + 32)),
    )
  )
}

/** The folders of the packages with code in this bundle that do not work in it. `root` is the app's folder. */
function misplaced({ metafile, outputs }: BuildOutput, root: string): Set<string> {
  const found = new Set<string>()
  if (!metafile) return found
  const used = new Set<string>()
  for (const output of Object.values(metafile.outputs))
    for (const [path, { bytesInOutput }] of Object.entries(output.inputs))
      if (bytesInOutput > 0) used.add(path)
  let bundle: string | undefined
  const written = (path: string): boolean => {
    const scripts = outputs.filter((output) => output.path.endsWith('.js'))
    bundle ??= scripts.map((output) => readFileSync(output.path, 'utf8')).join('\n')
    const text = JSON.stringify(path).slice(1, -1)
    return ['"', "'", '`'].some((quote) => bundle?.includes(text + quote))
  }
  const checked = new Set<string>()
  const linked = new Map<string, string | undefined>()
  for (const [path, input] of Object.entries(metafile.inputs)) {
    const file = resolve(path)
    // A plugin's module has no file.
    if (!used.has(path) || !code.test(file) || !existsSync(file)) continue
    // `require.resolve(…)` asks for the path of an installed file.
    for (const { kind, path: to, external } of input.imports) {
      const wanted = kind === 'require-resolve' && !external ? packageDir(resolve(to)) : undefined
      if (wanted) found.add(wanted)
    }
    const at = dirname(file)
    if (!packageDir(file) && !linked.has(at)) linked.set(at, linkedDir(at, root))
    const dir = packageDir(file) ?? linked.get(at)
    if (!dir || dir === framework || found.has(dir)) continue
    if (!checked.has(dir) && hasNativePart(dir)) found.add(dir)
    checked.add(dir)
    // The bundler puts a native file next to the bundle. An installed package can have libraries beside it.
    if (file.endsWith('.node') ? packageDir(file) : usesOwnPlace(file, written)) found.add(dir)
  }
  return found
}

/**
 * Whether the server's runtime loads this file as it is. Bun also takes TypeScript. Node finds what an ES module
 * imports only by its whole name, and JSON only with `with { type: 'json' }`.
 */
function loads(node: boolean, path: string, input?: BuildInputs[string]): boolean {
  const dir = packageDir(resolve(path))
  if (!dir || dir === framework) return false
  if (!node) return /\.(?:[cm]?[jt]s|json|node)$/.test(path)
  if (!/\.(?:[cm]?js|json|node)$/.test(path)) return false
  if (input?.format !== 'esm') return true
  return input.imports.every(({ kind, original = '', path: to, external, with: attributes }) => {
    if (external || !/^(?:import-statement|dynamic-import)$/.test(kind)) return true
    // Without a name in the code it is a helper that Bun adds.
    if (!original) return true
    if (to.endsWith('.json') && attributes?.type !== 'json') return false
    return !/^\.{0,2}(?:\/|$)/.test(original) || resolve(dirname(path), original) === resolve(to)
  })
}

/**
 * The packages that cannot be imports: one file needs the build, or something reaches a file of theirs by its path or
 * an alias (`paths` in tsconfig.json), which the runtime does not know. All of such a package stays in the bundle: it
 * must not run twice.
 */
function keptWhole(inputs: BuildInputs, node: boolean): Set<string | undefined> {
  const kept = new Set<string | undefined>()
  for (const path of builtInputs(inputs, (file, input) => loads(node, file, input)))
    kept.add(packageDir(resolve(path)))
  for (const [importer, input] of Object.entries(inputs)) {
    const from = resolve(importer)
    for (const { path, original, external } of input.imports) {
      const dir = external ? undefined : packageDir(resolve(path))
      if (!dir || dir === packageDir(from)) continue
      const name = packageName(original)
      // A package manager can install a package below another name, with a link to its folder.
      if (name && (name === nameOf(dir) || resolvePackage(name, dirname(from)) === dir)) continue
      kept.add(dir)
    }
  }
  return kept
}

/** The packages each installed package imports, by the names in its code. */
function importedPackages(inputs: BuildInputs): Map<string, Installed> {
  const found = new Map<string, Installed>()
  for (const [path, input] of Object.entries(inputs)) {
    const dir = packageDir(resolve(path))
    for (const imp of input.imports) {
      const to = imp.external ? undefined : packageDir(resolve(imp.path))
      const name = packageName(imp.original)
      if (!dir || !to || !name || to === dir) continue
      const names: Installed = found.get(dir) ?? new Map()
      found.set(dir, names.set(name, to))
    }
  }
  return found
}

/** What the package in `dir` loads: the packages its package.json asks for, and those its code imports. */
function needs(dir: string, imported: Installed = new Map()): Installed {
  const found: Installed = new Map()
  const json = manifest(dir)
  const optional = (peer: string): boolean => {
    const meta = isRecord(json.peerDependenciesMeta) ? json.peerDependenciesMeta[peer] : undefined
    return isRecord(meta) && meta.optional === true
  }
  for (const name of [
    ...keys(json.dependencies),
    ...keys(json.optionalDependencies),
    // An optional one can be a tool that is only here for development.
    ...keys(json.peerDependencies).filter((peer) => !optional(peer)),
  ]) {
    const at = resolvePackage(name, dir)
    if (at && at === packageDir(at)) found.set(name, at)
  }
  for (const [name, at] of imported) found.set(name, at)
  return new Map([...found].filter(([, at]) => at !== framework))
}

const BELOW = '/node_modules/'

/**
 * A `node_modules` folder with these packages and all they need: each path in it, and the folder it is copied from.
 * Another version of a package that is there goes below the one that needs it.
 */
function layout(roots: readonly string[], imported: Map<string, Installed>): Installed {
  const placed: Installed = new Map()
  // What `require(name)` gives there: the nearest one, from the package's own folder outwards.
  const nearest = (at: string, name: string): string | undefined => {
    const path = at.split(BELOW)
    for (let depth = path.length; depth >= 0; depth--) {
      const dir = placed.get([...path.slice(0, depth), name].join(BELOW))
      if (dir) return dir
    }
    return undefined
  }
  for (const dir of roots) {
    let at = nameOf(dir)
    while (placed.has(at)) at += '_'
    placed.set(at, dir)
  }
  // The loop also visits what it adds.
  for (const [at, dir] of placed)
    for (const [name, from] of needs(dir, imported.get(dir)))
      if (nearest(at, name) !== from) placed.set(placed.has(name) ? at + BELOW + name : name, from)
  return placed
}

const NAMESPACE = 'fyrqo-package'

/**
 * Leaves the imports of these packages to the runtime. `names` has their folders, each with its name in the output,
 * or with nothing: then it is imported from where it is installed.
 */
function leaveOut(inputs: BuildInputs, names: ReadonlyMap<string, string | undefined>): BunPlugin {
  const found = new Map<string, { file: string; to: string; esm: boolean }>()
  /** Every import this is about, as it is written. */
  const imports = new Set<string>()
  for (const [importer, input] of Object.entries(inputs))
    for (const { path, original = '', external } of input.imports) {
      const file = resolve(path)
      const dir = packageDir(file)
      const name = packageName(original)
      if (external || !dir || !name || !names.has(dir)) continue
      const at = names.get(dir)
      const rest = original.slice(name.length)
      // Without `exports`, Node's `import` takes a path below the package only as the whole name of a file.
      const whole = rest && manifest(dir).exports === undefined
      const below = whole ? file.slice(dir.length).replaceAll('\\', '/') : rest
      const esm = !at || inputs[path]?.format === 'esm'
      found.set(`${resolve(importer)}\0${original}`, { file, to: at ? at + below : file, esm })
      imports.add(original)
    }
  return {
    name: 'fyrqo:server-packages',
    setup(build) {
      // These imports and no others: a hook that matches a package and leaves it to Bun makes Bun 1.4 forget the
      // package's `sideEffects`, so modules nobody uses would be bundled, and run.
      build.onResolve({ filter: exactly(imports) }, ({ path, importer, kind }) => {
        const known = found.get(`${importer}\0${path}`)
        if (!known) return undefined
        if (kind === 'require-resolve') return { path: known.to, external: true }
        // Data, styles and the like are a part of the bundle.
        if (!code.test(known.file)) return undefined
        return known.esm
          ? { path: known.to, external: true }
          : { path: known.to, namespace: NAMESPACE }
      })
      // Node's `import` sees only some of the names a CommonJS module exports. `require` gives them all, as a bundle
      // does. It is one the bundler does not see: Bun 1.4 asks no hook about the imports of such a module.
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, ({ path }) => ({
        contents: `import { createRequire } from 'node:module'
module.exports = createRequire(import.meta.url)(${JSON.stringify(path)})`,
        loader: 'js',
      }))
    },
  }
}

function copy(placed: Installed, into: string): Pick<ServerPackages, 'bytes' | 'native'> {
  if (!placed.size) return { bytes: 0, native: false }
  for (const [at, dir] of placed) {
    // What it needs has a place of its own.
    const nested = join(dir, 'node_modules')
    const filter = (from: string): boolean => from !== nested
    cpSync(dir, join(into, at), { recursive: true, verbatimSymlinks: true, filter })
  }
  let bytes = 0
  let native = [...placed.values()].some(forPlatform)
  for (const file of new Bun.Glob('**/*').scanSync({ cwd: into, dot: true })) {
    bytes += statSync(join(into, file)).size
    native ||= file.endsWith('.node')
  }
  return { bytes, native }
}

/** Adapters whose output is files made here, without a server. */
const NO_SERVER = ['fyrqo/adapters/static', 'fyrqo/tauri']

/** Whether the server that the build bundles is the one that runs later. */
export const servesBundle = ({
  adapter,
  backend,
}: Pick<ResolvedConfig, 'adapter' | 'backend'>): boolean =>
  !isNative(backend.runtime) && !NO_SERVER.includes(adapter?.name ?? '')

/** Bundles the server, without the packages that do not work in a bundle. */
export async function bundleServerPackages(
  build: BuildConfig,
  config: {
    root: string
    adapter: Pick<Adapter, 'name' | 'serverTarget'> | undefined
    backend: Pick<ResolvedConfig['backend'], 'runtime'>
  },
  options: { dev?: boolean; inProcess?: boolean; outDir: string },
): Promise<{ server: BuildOutput; packages?: ServerPackages }> {
  // Only Workers and edge functions are bundled as for a browser.
  const server = await (build.target === 'browser' ? bundleForHost(build) : Bun.build(build))
  // Dev loads packages on its own. Workers and edge functions have no files, and a native server no packages.
  const plain =
    (options.dev && !options.inProcess) ||
    build.target === 'browser' ||
    isNative(config.backend.runtime)
  if (plain || !server.success || !server.metafile) return { server }
  const found = misplaced(server, config.root)
  if (!found.size) return { server }

  const { metafile } = server
  const { inputs } = metafile
  const without = async (names: ReadonlyMap<string, string | undefined>): Promise<BuildOutput> => {
    for (const output of server.outputs) rmSync(output.path, { force: true })
    return Bun.build({ ...build, plugins: [...(build.plugins ?? []), leaveOut(inputs, names)] })
  }
  const { adapter } = config
  // It only runs here, where the packages are installed.
  const here = options.inProcess || NO_SERVER.includes(adapter?.name ?? '')
  const node = !here && !!adapter && adapter.serverTarget !== 'bun'
  const bundled = keptWhole(inputs, node)
  const roots = [...found].filter((dir) => packageDir(dir) && !bundled.has(dir)).sort()
  if (here) {
    if (!roots.length) return { server }
    const result = await without(new Map(roots.map((dir) => [dir, undefined])))
    return { server: { ...result, metafile } }
  }
  const placed = layout(roots, importedPackages(inputs))
  // The rest of the server uses the copies of what they need too, so there is one of each.
  const names = new Map<string, string>()
  for (const [at, dir] of placed) if (!at.includes(BELOW) && !bundled.has(dir)) names.set(dir, at)
  const result = names.size ? await without(names) : server
  const left = misplaced(result, config.root)
  return {
    // What comes next wants to know what the app imports, wherever that code is.
    server: { ...result, metafile },
    packages: {
      copied: roots.filter((dir) => !left.has(dir)).map(nameOf),
      folders: [...placed.values()],
      left: [...left].map(nameOf).sort(),
      ...copy(placed, join(options.outDir, 'node_modules')),
    },
  }
}

/** The lines about them at the end of a build. */
export function packageNotes(packages: Omit<ServerPackages, 'folders'> | undefined): string[] {
  if (!packages) return []
  const { copied, bytes, native, left } = packages
  const kb = bytes / 1024
  const size = kb < 1024 ? `${Math.ceil(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`
  const notes: string[] = []
  if (copied.length)
    notes.push(
      `packages copied next to the server, because a bundle cannot hold them: ${copied.join(', ')} (${size} with what they need)`,
    )
  if (native)
    notes.push(
      `native parts among them are for ${process.platform} ${process.arch}: build on the kind of machine the server runs on`,
    )
  if (left.length)
    notes.push(
      `[fyrqo] packages that read files of their own, but are compiled as a part of the app: ${left.join(', ')}. Those files must be installed where the server runs`,
    )
  return notes
}
