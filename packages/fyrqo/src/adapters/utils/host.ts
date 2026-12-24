/** Server code for the hosts that run neither Node nor Bun: Cloudflare Workers and Vercel's Edge runtime. */
import { readFileSync, rmSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join } from 'node:path'
import type { BuildConfig, BuildOutput, BunPlugin, PluginBuilder } from 'bun'
import {
  CLOUDFLARE_CONDITIONS,
  VERCEL_EDGE_BUNDLED,
  VERCEL_EDGE_CONDITIONS,
  VERCEL_EDGE_MODULES,
} from '#config/defaults-hosts'
import { isRecord } from '#config/guards'

/** Each host's own `exports` conditions. */
export const EDGE_CONDITIONS = { cloudflare: CLOUDFLARE_CONDITIONS, vercel: VERCEL_EDGE_CONDITIONS }
export type EdgeHost = keyof typeof EDGE_CONDITIONS

/** The hosts as messages name them. */
export const EDGE_NAMES: Record<EdgeHost, string> = {
  cloudflare: 'Cloudflare',
  vercel: "Vercel's Edge runtime",
}

/** The host an adapter builds for, when it is one of these. */
export function edgeHost(adapter: { name: string } | undefined): EdgeHost | undefined {
  if (adapter?.name === 'fyrqo/adapters/cloudflare') return 'cloudflare'
  return adapter?.name === 'fyrqo/adapters/vercel' ? 'vercel' : undefined
}

/** Node's modules that packages also import without `node:`. Bun lists some of its own with them. */
const BARE = new Set(builtinModules.filter((m) => !/^(bun|_|node:)|^(ws|undici)$/.test(m)))

/** `crypto` for `node:crypto` and `crypto`; `undefined` for what is not a module of Node. */
function nodeModule(path: string): string | undefined {
  if (path.startsWith('node:')) return path.slice('node:'.length)
  return BARE.has(path) ? path : undefined
}

/** Bun's own modules: `bun`, `bun:sqlite`. */
export const BUN_MODULE: RegExp = /^bun(?::|$)/

type OnResolve = Parameters<PluginBuilder['onResolve']>[1]

/** A filter for these imports and no others. */
export const exactly = (imports: Iterable<string>): RegExp =>
  new RegExp(`^(?:${[...imports].map(RegExp.escape).join('|')})$`)

/** Whether functions on Vercel's Edge runtime cannot have this Node module. */
export const edgeLacks = (name: string): boolean =>
  ![...VERCEL_EDGE_MODULES, ...VERCEL_EDGE_BUNDLED, 'process'].includes(name)

/** What a virtual module's path starts with: it must differ from the path of the module it imports. */
const REQUIRED = 'required:'
/** The same for a module that is not there: an `import()` of it rejects. */
const MISSING = 'missing:'
const NAMESPACE = 'fyrqo-host'

/** For a host without Bun: an `import()` of one of Bun's modules rejects there, and the bundle can be made. */
const withoutBun: OnResolve = ({ path, kind }) =>
  kind === 'import-statement' ? undefined : { path: `${MISSING}${path}`, namespace: NAMESPACE }

/** The code that stands for a module the host does not have. */
const missingModule = (host: EdgeHost, path: string): string =>
  `throw new Error(${JSON.stringify(`${EDGE_NAMES[host]} does not have ${path.slice(MISSING.length)}`)})`

/** The Node module `hostModules` left to the host with this import of a metafile, also for a package that requires it. */
export function leftToHost(imp: { path: string; external?: boolean }): string | undefined {
  const required = `${NAMESPACE}:${REQUIRED}`
  if (imp.path.startsWith(required)) return imp.path.slice(required.length)
  return imp.external && imp.path.startsWith('node:') ? imp.path.slice('node:'.length) : undefined
}

/** `module.exports` of the modules the Edge runtime has (`own`): what Node gives a package that requires them. */
const EDGE_EXPORTS: Record<string, string> = {
  assert: 'Object.assign((...args) => own.ok(...args), own)',
  events: 'own.EventEmitter',
  // It has a few functions of it.
  util: "{ ...require('node:util'), ...own }",
}

/** The code that stands for a Node module in a function on the Edge runtime. */
function edgeModule(name: string): string {
  if (name === 'process') return 'module.exports = globalThis.process'
  if (VERCEL_EDGE_MODULES.includes(name))
    return `import * as own from 'node:${name}'\nmodule.exports = ${EDGE_EXPORTS[name] ?? 'own'}`
  // What Bun has for browsers: a whole module, a part of one or an empty one. Packages look what is there.
  return `const own = require('node:${name}')\nmodule.exports = own.__esModule ? { ...own } : own`
}

/** `package.json` files by folder, as far as one bundle needs them. */
function manifests(): (file: string) => Record<string, unknown> | undefined {
  const known = new Map<string, Record<string, unknown> | undefined>()
  const nearest = (dir: string): Record<string, unknown> | undefined => {
    if (known.has(dir)) return known.get(dir)
    let found: Record<string, unknown> | undefined
    try {
      const json: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      // One without a name only says how to read the files next to it.
      if (isRecord(json) && json.name !== undefined) found = json
    } catch {
      // None here.
    }
    if (!found && dirname(dir) !== dir) found = nearest(dirname(dir))
    known.set(dir, found)
    return found
  }
  return (file) => nearest(dirname(file))
}

/** Whether the module at `entry` and all it imports run without a module of Node or Bun. */
function standalone(entry: string): boolean {
  const files = new Set([entry])
  const scanner = new Bun.Transpiler({ loader: 'js' })
  try {
    for (const file of files)
      if (/\.[cm]?js$/.test(file))
        for (const { path } of scanner.scanImports(readFileSync(file, 'utf8'))) {
          if (nodeModule(path) !== undefined || /^bun(:|$)/.test(path)) return false
          files.add(Bun.resolveSync(path, dirname(file)))
        }
    return true
  } catch {
    return false
  }
}

/**
 * Bundles server code for `host`. Node's modules stay imports. Packages give the entry they have for the host, as in
 * the host's own bundler. Where that would be the one for browsers and the package has another for servers that
 * needs no Node module (Lit), it is that one: this code never runs in a browser.
 */
export function hostModules(host: EdgeHost): BunPlugin {
  const manifest = manifests()
  const entries = new Map<string, string | undefined>()
  /** The imports that got another entry, as they are written. */
  const answered = new Set<string>()
  let again = false
  const named = new RegExp(`"(${EDGE_CONDITIONS[host].join('|')}|bun)":`)
  const serverEntry = (path: string, from: string): string | undefined => {
    const key = `${from}\n${path}`
    if (entries.has(key)) return entries.get(key)
    let entry: string | undefined
    try {
      const file = Bun.resolveSync(path, from)
      const exports = JSON.stringify(manifest(file)?.exports) ?? ''
      if (exports.includes('"browser":') && !named.test(exports) && standalone(file)) entry = file
    } catch {
      // The bundler names what it cannot find.
    }
    entries.set(key, entry)
    return entry
  }
  /** Whether the package of `importer` says what stands in for this module outside Node (`"browser": { "fs": false }`). */
  const replaced = (importer: string, name: string): boolean => {
    const map = manifest(importer)?.browser
    return isRecord(map) && (name in map || `node:${name}` in map)
  }
  return {
    name: `fyrqo:${host}`,
    setup(build) {
      // For a second bundle (`bundleForHost`), the packages this has an answer to are known.
      const packages = again ? exactly(answered) : /^[@\w]/
      again = true
      const leave: OnResolve = ({ path, importer, kind }) => {
        const name = nodeModule(path)
        if (name === undefined) return undefined
        if (host === 'vercel' && edgeLacks(name) && replaced(importer, name)) return undefined
        return kind === 'require-call'
          ? { path: `${REQUIRED}${name}`, namespace: NAMESPACE }
          : { path: `node:${name}`, external: true }
      }
      build.onResolve({ filter: /^node:/ }, leave)
      build.onResolve({ filter: exactly(BARE) }, leave)
      build.onResolve({ filter: packages }, ({ path, resolveDir, kind }) => {
        if (nodeModule(path) !== undefined) return undefined
        if (kind !== 'import-statement' && kind !== 'dynamic-import') return undefined
        const entry = serverEntry(path, resolveDir)
        if (entry === undefined) return undefined
        answered.add(path)
        return { path: entry }
      })
      build.onResolve({ filter: BUN_MODULE }, withoutBun)
      // An ES module has no `require`: what a CommonJS package requires is imported for it.
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, ({ path }) => ({
        contents: path.startsWith(MISSING)
          ? missingModule(host, path)
          : `import own from ${JSON.stringify(`node:${path.slice(REQUIRED.length)}`)}\nmodule.exports = own`,
        loader: 'js',
      }))
    },
  }
}

/** The Node modules of a function on Vercel's Edge runtime, whose imports name them `node:…` (what `hostModules` left). */
function edgeModules(): BunPlugin {
  return {
    name: 'fyrqo:edge',
    setup(build) {
      build.onResolve({ filter: /^node:/ }, ({ path, importer, kind }) => {
        const name = path.slice('node:'.length)
        if (!importer.startsWith(REQUIRED))
          return {
            path:
              kind === 'dynamic-import' && edgeLacks(name)
                ? `${MISSING}${path}`
                : `${REQUIRED}${name}`,
            namespace: NAMESPACE,
          }
        // Asked for by the code below: the runtime's own, or else the one Bun bundles for browsers.
        return kind === 'require-call' ? undefined : { path, external: true }
      })
      build.onResolve({ filter: BUN_MODULE }, withoutBun)
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, ({ path }) => ({
        contents: path.startsWith(MISSING)
          ? missingModule('vercel', path)
          : edgeModule(path.slice(REQUIRED.length)),
        loader: 'js',
      }))
    },
  }
}

/** The first Bun that keeps to a package's `sideEffects` whatever a resolve hook asks about. */
const KEEPS_SIDE_EFFECTS = '1.5.0'

/**
 * Bundles with `hostModules`. Bun 1.4 forgets the `sideEffects` of each package that a resolve hook matches, also when
 * the hook leaves it to Bun, so modules that nobody uses would be in the bundle, and run. There a second bundle is made,
 * for which the hook asks only about the imports it has an answer to.
 */
export async function bundleForHost(build: BuildConfig): Promise<BuildOutput> {
  const first = await Bun.build(build)
  if (!first.success || Bun.semver.order(Bun.version, KEEPS_SIDE_EFFECTS) >= 0) return first
  if (build.outdir) for (const { path } of first.outputs) rmSync(path, { force: true })
  return Bun.build(build)
}

/** Bundles what a host runs. */
export function hostBundle(host: EdgeHost, build: BuildConfig): Promise<BuildOutput> {
  const own = { target: 'browser', conditions: EDGE_CONDITIONS[host] } as const
  // For Vercel, the server is one file by now, and imports no package.
  if (host === 'vercel') return Bun.build({ ...build, ...own, plugins: [edgeModules()] })
  return bundleForHost({ ...build, ...own, plugins: [hostModules(host)] })
}
