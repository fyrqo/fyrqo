/**
 * `fyrqo migrate one-package`: moves an app from the `@fyrqo/*` packages to `fyrqo` alone (RFC 0010). It rewrites the
 * import paths in the app's code and tsconfig, removes `@fyrqo/*` from package.json and depends on `fyrqo` at this
 * version. It never loads the app's config, which may import a package that is already gone.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Where each old public entry point went, among fyrqo's import paths. Missing: internal to fyrqo now. */
export const MOVED_IMPORTS: Readonly<Record<string, string>> = {
  '@fyrqo/core': 'fyrqo',
  '@fyrqo/core/jsx-runtime': 'fyrqo/jsx-runtime',
  '@fyrqo/core/jsx-dev-runtime': 'fyrqo/jsx-dev-runtime',
  '@fyrqo/dom/navigation': 'fyrqo/navigation',
  '@fyrqo/fmt': 'fyrqo/fmt',
  '@fyrqo/image': 'fyrqo/image',
  '@fyrqo/openapi': 'fyrqo/openapi',
  '@fyrqo/openapi/client': 'fyrqo/client',
  '@fyrqo/realtime': 'fyrqo/realtime',
  '@fyrqo/realtime/client': 'fyrqo/realtime',
  '@fyrqo/router': 'fyrqo/router',
  '@fyrqo/server': 'fyrqo/server',
  '@fyrqo/store': 'fyrqo/store',
  '@fyrqo/adapter-aws-lambda': 'fyrqo/adapters/aws-lambda',
  '@fyrqo/adapter-bun': 'fyrqo/adapters/bun',
  '@fyrqo/adapter-cloudflare': 'fyrqo/adapters/cloudflare',
  '@fyrqo/adapter-cloudflare/runtime': 'fyrqo/adapters/cloudflare/runtime',
  '@fyrqo/adapter-deno': 'fyrqo/adapters/deno',
  '@fyrqo/adapter-netlify': 'fyrqo/adapters/netlify',
  '@fyrqo/adapter-node': 'fyrqo/adapters/node',
  '@fyrqo/adapter-rust': 'fyrqo/adapters/rust',
  '@fyrqo/adapter-static': 'fyrqo/adapters/static',
  '@fyrqo/adapter-utils': 'fyrqo/adapters/utils',
  '@fyrqo/adapter-vercel': 'fyrqo/adapters/vercel',
  '@fyrqo/target-tauri': 'fyrqo/tauri',
  '@fyrqo/target-tauri/client': 'fyrqo/tauri/client',
}

/** A quoted `@fyrqo/...` specifier: imports, `import()`, `export from`, `jsxImportSource`, tsconfig `types`. */
const SPECIFIER = /(['"])(@fyrqo\/[a-z0-9-]+(?:\/[a-z0-9-]+)*)\1/g

/** The files whose specifiers are rewritten. package.json is handled on its own. */
const CODE = /\.(?:[mc]?[jt]sx?)$|^(?:tsconfig.*|jsconfig)\.json$/

/** Folders never walked: dependencies, build output, generated files, other tools' state. */
const SKIP = new Set(['node_modules', 'dist', 'build', 'target', 'coverage'])

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const

/** The new text of a code file (`undefined` if nothing changes), and the old specifiers with no public path. */
export function migrateImports(source: string): { text: string | undefined; internal: string[] } {
  const internal = new Set<string>()
  const text = source.replace(SPECIFIER, (m, quote: string, spec: string) => {
    const to = MOVED_IMPORTS[spec]
    if (to) return `${quote}${to}${quote}`
    internal.add(spec)
    return m
  })
  return { text: text === source ? undefined : text, internal: [...internal].sort() }
}

type Deps = Record<string, string>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A dependency field as name → spec (non-string entries are dropped: package managers reject them anyway). */
function depsIn(pkg: Record<string, unknown>, field: string): Deps | undefined {
  const value = pkg[field]
  if (!isRecord(value)) return undefined
  const deps: Deps = {}
  for (const [name, spec] of Object.entries(value)) if (typeof spec === 'string') deps[name] = spec
  return deps
}

const sorted = (deps: Deps): Deps =>
  Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)))

/**
 * The new text of a package.json (`undefined` if nothing changes): no `@fyrqo/*` entries, and `fyrqo` in a range that
 * includes `version`, added only where `@fyrqo/*` was. A `fyrqo` that is not a version range (`workspace:`, `file:`,
 * a URL) is left as it is. `devExtra` (og's packages, when the app uses og) is added to devDependencies where missing.
 */
export function migratePackageJson(
  source: string,
  version: string,
  devExtra: Readonly<Deps> = {},
): { text: string | undefined; removed: string[] } {
  const pkg: unknown = JSON.parse(source)
  if (!isRecord(pkg)) return { text: undefined, removed: [] }
  const removed: string[] = []
  const wanted = `^${version}`
  let fyrqoField: string | undefined
  let changed = false
  for (const field of DEP_FIELDS) {
    const deps = depsIn(pkg, field)
    if (!deps) continue
    for (const name of Object.keys(deps)) {
      if (!name.startsWith('@fyrqo/')) continue
      delete deps[name]
      removed.push(name)
    }
    const range = deps.fyrqo
    if (range !== undefined && !fyrqoField) {
      fyrqoField = field
      if (isRange(range) && !Bun.semver.satisfies(version, range)) {
        deps.fyrqo = wanted
        changed = true
      }
    }
    pkg[field] = deps
  }
  if (removed.length) changed = true
  if (!fyrqoField && removed.length) {
    pkg.dependencies = sorted({ ...depsIn(pkg, 'dependencies'), fyrqo: wanted })
    changed = true
  }
  if (removed.length || fyrqoField) {
    const dev = depsIn(pkg, 'devDependencies') ?? {}
    const all = { ...depsIn(pkg, 'dependencies'), ...dev }
    const add = Object.entries(devExtra).filter(([name]) => all[name] === undefined)
    if (add.length) {
      pkg.devDependencies = sorted({ ...dev, ...Object.fromEntries(add) })
      changed = true
    }
  }
  if (!changed) return { text: undefined, removed }
  const indent = /^[ \t]+(?=")/m.exec(source)?.[0] ?? '  '
  const text = `${JSON.stringify(pkg, null, indent)}${source.endsWith('\n') ? '\n' : ''}`
  return { text, removed: removed.sort() }
}

/** A semver range, as opposed to a protocol (`workspace:`, `file:`, `npm:`) or a URL. */
function isRange(spec: string): boolean {
  return !spec.includes(':') && !spec.includes('/')
}

/** Whether the app's config turns on link preview images (`og: {…}`), read as text: loading it may fail mid-move. */
function usesOg(root: string): boolean {
  for (const name of [
    'fyrqo.config.ts',
    'fyrqo.config.mts',
    'fyrqo.config.js',
    'fyrqo.config.mjs',
  ]) {
    const file = join(root, name)
    if (existsSync(file)) return /^\s*og\s*:/m.test(readFileSync(file, 'utf8'))
  }
  return false
}

/** What `migrateOnePackage` changed: files (relative to the root) and the imports left for the author. */
export interface OnePackageResult {
  changed: string[]
  removed: string[]
  internal: { file: string; specifiers: string[] }[]
}

/** Rewrites an app in place (see the module comment). */
export function migrateOnePackage(
  root: string,
  version: string,
  ogPackages: Readonly<Deps> = {},
): OnePackageResult {
  const result: OnePackageResult = { changed: [], removed: [], internal: [] }
  // og's packages are optional since 0.7 (RFC 0013): the app's own package.json gets them when its config uses og.
  const devExtra = usesOg(root) ? ogPackages : {}
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) walk(join(dir, entry.name), path)
        continue
      }
      if (!entry.isFile()) continue
      const file = join(dir, entry.name)
      if (entry.name === 'package.json') {
        const extra = path === 'package.json' ? devExtra : {}
        const { text, removed } = migratePackageJson(readFileSync(file, 'utf8'), version, extra)
        result.removed.push(...removed)
        if (text !== undefined) {
          writeFileSync(file, text)
          result.changed.push(path)
        }
      } else if (CODE.test(entry.name)) {
        const { text, internal } = migrateImports(readFileSync(file, 'utf8'))
        if (internal.length) result.internal.push({ file: path, specifiers: internal })
        if (text !== undefined) {
          writeFileSync(file, text)
          result.changed.push(path)
        }
      }
    }
  }
  walk(root, '')
  result.changed.sort()
  result.removed = [...new Set(result.removed)].sort()
  return result
}
