/**
 * The test registry: every file of the repository in its place (package → area → module → file), what each file
 * uses, what is generated or built from what, and every unit the preflight runs with what it depends on. The
 * preflight hashes a unit by the files it reaches here (`scripts/preflight-cache.ts`), so a change runs again the
 * units that use it, and no other.
 *
 *   bun scripts/registry.ts            writes scripts/registry.json (a step of `bun run gen`)
 *   bun scripts/registry.ts --check    exits 1 when scripts/registry.json is out of date (`bun run gen:check`)
 *   bun scripts/registry.ts --usage    which real app imports which export of `fyrqo`, and which Prismora elements
 *                                      and stylesheets they use; the checkouts of the site and the templates
 *                                      included when they are beside this one (writes nothing)
 *
 * Generated from the code and from `scripts/registry.config.ts`, which holds the little the code cannot show. The
 * edges a file can have:
 * - `imports`: what it imports when it runs (oxc's syntax tree; `#<area>` through the package's `imports` map,
 *   `fyrqo/*` through its `exports`, and `fyrqo/jsx-runtime` for a `.tsx` file); `lazy`: an `import()`, or a
 *   string that is a specifier (`'#dom/loader'`, measured by the size check); `types`: `import type` (a type check
 *   reads it, a run never does);
 * - `reads`: a file or folder it names: `join(import.meta.dir, '..', 'examples', 'basic')`, `include_str!` in
 *   Rust, a path in a string of a script or a test. A folder with a `fyrqo.config.ts` is an app: reading it builds
 *   it, which `loads` what `APP_BUILD` lists (and the crates, for an app with a Rust crate);
 * - `generatedBy`: a generated file → what it is generated from (`GENERATED`);
 * - `cargo`: a test or script that runs Cargo on the crates of this repository (`RUNS_CARGO`).
 * A crate depends on its files, the crates it depends on (its `Cargo.toml`), `Cargo.lock` and the Cargo settings.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { AREA_NAMES, AREAS as FYRQO_AREAS } from './areas.ts'
import {
  APP_BUILD,
  AREAS,
  GENERATED,
  HOSTS,
  LINTED,
  NOT_TESTED,
  READS_EVERYTHING,
  RUNS_CARGO,
  RUNTIME_CONFIG,
  RUST_TOOLS,
  SCANNED,
  TYPED,
} from './registry.config.ts'

const ROOT = join(import.meta.dir, '..')
export const REGISTRY_FILE = 'scripts/registry.json'

export interface FileEntry {
  module: string
  imports?: string[]
  lazy?: string[]
  types?: string[]
  reads?: string[]
  generatedBy?: string
  /** It runs Cargo on the crates of this repository (`RUNS_CARGO`). */
  cargo?: true
  /** It runs a tool of the Rust toolchain (`RUST_TOOLS`). */
  rust?: true
}

export interface ModuleEntry {
  package: string
  area: string
}

/**
 * What a unit reads as a whole: every file, what Biome lints, or the files of some extensions (`typed`: what
 * TypeScript reads, `scanned`: what CodeQL reads; tsconfigs included).
 */
export type Inputs = 'everything' | 'biome' | 'typed' | 'scanned'

/** The flag of `bun run preflight` that runs a unit: the main job runs without one. */
export type Job = 'main' | 'oldest' | 'rust' | 'e2e' | 'codeql'

export interface UnitEntry {
  /** `producer`: makes what the others need, runs when one of them runs. `results`: reads other units' results. */
  kind: 'producer' | 'step' | 'test' | 'results'
  job: Job
  cmd: string[]
  inputs?: Inputs
  /** Where its closure starts: files, folders (`dir/`) and artifacts (`app:…`, `crate:…`). */
  roots?: string[]
  /** Its roots only, nothing they use: a formatter reads each file alone. */
  shallow?: true
  /** The test files a test unit runs. */
  tests?: string[]
  /** The units whose results a results unit reads. */
  after?: string[]
}

export interface Registry {
  about: string
  packages: Record<string, string>
  areas: Record<string, { about: string; modules: number; files: number }>
  modules: Record<string, ModuleEntry>
  /** Build outputs and groups of inputs: an app's build, a crate, a generator. */
  artifacts: Record<string, { from: string[] }>
  units: Record<string, UnitEntry>
  /** The files no unit tests, by path, and why (`NOT_TESTED`). */
  untested: Record<string, string>
  files: Record<string, FileEntry>
}

// ---------------------------------------------------------------------------------------------------------------
// Small readers, so nothing parsed is trusted without a check.

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const field = (v: unknown, key: string): unknown => (isRecord(v) ? v[key] : undefined)
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'))
const ext = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''

/** Runs git; its errors stop the registry (an empty answer would read as a repository with no files). */
const git = (args: string[], cwd = ROOT): string => {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  if (r.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${r.stderr.toString().trim()}`)
  return r.stdout.toString()
}

/** Every file of the work tree that git tracks or would track (new files that are not ignored), that exists. */
export function listFiles(root = ROOT): string[] {
  const all = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root)
    .split('\0')
    .filter(Boolean)
  return [...new Set(all)].filter((f) => existsSync(join(root, f))).sort()
}

const literally = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

/** A path of the config matches: `dir/` a folder, `*` within one folder, otherwise the file itself. */
export function matches(pattern: string, path: string): boolean {
  if (pattern.endsWith('/')) return path.startsWith(pattern)
  if (pattern.includes('*'))
    return new RegExp(`^${pattern.split('*').map(literally).join('[^/]*')}$`).test(path)
  return path === pattern
}

/** A Biome `files.includes` pattern: `**` any depth, `*` within a folder, a plain path also what is under it. */
function biomeGlob(pattern: string): RegExp {
  const body = pattern
    .replace(/^\*\*\//, '')
    .split('**')
    .map((part) => part.split('*').map(literally).join('[^/]*'))
    .join('.*')
  const anywhere = pattern.startsWith('**/')
  return new RegExp(`^${anywhere ? '(?:.*/)?' : ''}${body}(/.*)?$`)
}

/** The files Biome checks: biome.json's `files.includes`, its `!` patterns taken out. */
export function biomeFiles(files: string[], root = ROOT): string[] {
  const includes = field(field(readJson(join(root, 'biome.json')), 'files'), 'includes')
  const patterns = Array.isArray(includes) ? includes.flatMap((p) => text(p) ?? []) : ['**']
  const keep = patterns.filter((p) => !p.startsWith('!')).map(biomeGlob)
  const drop = patterns.filter((p) => p.startsWith('!')).map((p) => biomeGlob(p.slice(1)))
  return files.filter(
    (f) => LINTED.includes(ext(f)) && keep.some((r) => r.test(f)) && !drop.some((r) => r.test(f)),
  )
}

/** A test file, by Bun's rule: `*.test.*`, `*_test.*`, `*.spec.*`, `*_spec.*` with a JS or TS extension. */
export const isTestFile = (path: string): boolean =>
  /(?:\.|_)(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(path)

// ---------------------------------------------------------------------------------------------------------------
// The workspace: npm packages, crates, apps.

interface Crate {
  name: string
  dir: string
  /** The crates of the workspace it depends on (normal, dev and target dependencies). */
  deps: string[]
}

/** The tables of a Cargo.toml that list dependencies, at any depth (`target.'cfg(…)'.dependencies` too). */
function dependencyTables(
  toml: unknown,
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (!isRecord(toml)) return out
  for (const [key, value] of Object.entries(toml)) {
    if (!isRecord(value)) continue
    if (/^(dev-|build-)?dependencies$/.test(key)) out.push(value)
    else dependencyTables(value, out)
  }
  return out
}

/** The crates of the Cargo workspace (its `members`), each with the workspace crates it depends on. */
export function crates(files: string[], root = ROOT): Crate[] {
  if (!files.includes('Cargo.toml')) return []
  const workspace = field(
    Bun.TOML.parse(readFileSync(join(root, 'Cargo.toml'), 'utf8')),
    'workspace',
  )
  const members = field(workspace, 'members')
  const patterns = Array.isArray(members) ? members.flatMap((m) => text(m) ?? []) : []
  const shared = field(workspace, 'dependencies')
  const found: { name: string; dir: string; toml: unknown }[] = []
  for (const f of files) {
    const dir = posix.dirname(f)
    if (posix.basename(f) !== 'Cargo.toml' || !patterns.some((p) => matches(p, dir))) continue
    const toml = Bun.TOML.parse(readFileSync(join(root, f), 'utf8'))
    const name = text(field(field(toml, 'package'), 'name'))
    if (name) found.push({ name, dir, toml })
  }
  const byDir = new Map(found.map((c) => [c.dir, c.name]))
  return found.map((c) => {
    const deps = new Set<string>()
    for (const table of dependencyTables(c.toml))
      for (const [name, spec] of Object.entries(table)) {
        // `fyrqo.workspace = true` takes the path from the workspace's own table.
        const path = text(
          field(field(spec, 'workspace') === true ? field(shared, name) : spec, 'path'),
        )
        const target = path
          ? byDir.get(
              posix.normalize(field(spec, 'workspace') === true ? path : posix.join(c.dir, path)),
            )
          : undefined
        if (target && target !== c.name) deps.add(target)
      }
    return { name: c.name, dir: c.dir, deps: [...deps].sort() }
  })
}

/** The npm packages of the workspace (root `workspaces`), by name, with the root's. */
function npmPackages(files: string[], root = ROOT): Map<string, string> {
  const manifest = readJson(join(root, 'package.json'))
  const workspaces = field(manifest, 'workspaces')
  const patterns = Array.isArray(workspaces) ? workspaces.flatMap((w) => text(w) ?? []) : []
  const out = new Map<string, string>([[text(field(manifest, 'name')) ?? 'root', '.']])
  for (const f of files) {
    if (posix.basename(f) !== 'package.json') continue
    const dir = posix.dirname(f)
    if (!patterns.some((p) => matches(p, dir))) continue
    const name = text(field(readJson(join(root, f)), 'name'))
    if (name) out.set(name, dir)
  }
  return out
}

/** The apps: every folder with a `fyrqo.config.ts`. */
export const appsOf = (files: string[]): string[] =>
  files.filter((f) => posix.basename(f) === 'fyrqo.config.ts').map((f) => posix.dirname(f))

// ---------------------------------------------------------------------------------------------------------------
// Parsing.

interface SyntaxNode {
  type: string
  start: number
  [key: string]: unknown
}

const isNode = (value: unknown): value is SyntaxNode =>
  isRecord(value) && typeof value.type === 'string' && typeof value.start === 'number'

/** Every node of a syntax tree, depth first. */
function* walk(value: unknown): Generator<SyntaxNode> {
  if (Array.isArray(value)) {
    for (const item of value) yield* walk(item)
    return
  }
  if (!isNode(value)) return
  yield value
  for (const key of Object.keys(value)) if (key !== 'type') yield* walk(value[key])
}

interface Parsed {
  imports: string[]
  lazy: string[]
  types: string[]
  /** Paths it builds from its own folder (`join(import.meta.dir, …)`); `partial` when the rest is computed. */
  paths: { path: string; partial: boolean }[]
  /** Its string literals, whole. */
  strings: string[]
}

/** A string literal's text, or a template literal's without expressions. */
function literal(node: unknown): string | undefined {
  if (!isNode(node)) return undefined
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral') {
    const quasis = node.quasis
    const exprs = node.expressions
    if (Array.isArray(quasis) && Array.isArray(exprs) && exprs.length === 0)
      return text(field(field(quasis[0], 'value'), 'cooked'))
  }
  return undefined
}

const isImportMeta = (node: unknown, prop: string[]): boolean =>
  isNode(node) &&
  node.type === 'MemberExpression' &&
  isNode(node.object) &&
  node.object.type === 'MetaProperty' &&
  prop.includes(text(field(node.property, 'name')) ?? '')

/** `join`, `resolve`, `path.join`, `posix.resolve`, …: a call that makes a path from its arguments. */
function pathCall(node: SyntaxNode): boolean {
  const callee = node.callee
  const name = isNode(callee)
    ? callee.type === 'Identifier'
      ? text(callee.name)
      : callee.type === 'MemberExpression'
        ? text(field(callee.property, 'name'))
        : undefined
    : undefined
  return name === 'join' || name === 'resolve'
}

/** Functions that compute a path without reading it. */
const PATH_FUNCTIONS = new Set([
  'join',
  'resolve',
  'relative',
  'dirname',
  'basename',
  'extname',
  'normalize',
])

/**
 * The paths a script makes from where it is: `join(import.meta.dir, '..', 'examples')`, `resolve(__dirname, …)`,
 * `new URL('../x', import.meta.url)`, and the constants that hold one (`const ROOT = join(import.meta.dir, '..')`
 * then `join(ROOT, 'docs')`). Paths are relative to the repository; one with a computed part is `partial`.
 */
function pathsOf(program: unknown, file: string): Parsed['paths'] {
  const here = posix.dirname(file)
  const constants = new Map<string, Set<string>>()
  type Value = { path: string; partial: boolean } | undefined
  const evaluate = (node: unknown): Value => {
    if (!isNode(node)) return undefined
    if (isImportMeta(node, ['dir', 'dirname'])) return { path: here, partial: false }
    if (node.type === 'Identifier') {
      if (node.name === '__dirname') return { path: here, partial: false }
      const known = constants.get(text(node.name) ?? '')
      const only = known?.size === 1 ? [...known][0] : undefined
      return only === undefined ? undefined : { path: only, partial: false }
    }
    if (node.type === 'NewExpression' && text(field(node.callee, 'name')) === 'URL') {
      const args = node.arguments
      const rel = Array.isArray(args) ? literal(args[0]) : undefined
      if (rel !== undefined && Array.isArray(args) && isImportMeta(args[1], ['url']))
        return { path: posix.join(here, rel), partial: false }
      return undefined
    }
    if (node.type === 'CallExpression' && text(field(node.callee, 'name')) === 'fileURLToPath') {
      const args = node.arguments
      return Array.isArray(args) ? evaluate(args[0]) : undefined
    }
    if (node.type === 'CallExpression' && pathCall(node)) {
      const args = node.arguments
      if (!Array.isArray(args) || args.length === 0) return undefined
      const base = evaluate(args[0])
      if (!base) return undefined
      let path = base.path
      for (const arg of args.slice(1)) {
        const piece = literal(arg)
        if (piece === undefined) return { path, partial: true }
        path = piece.startsWith('/') ? piece : posix.join(path, piece)
      }
      return { path, partial: base.partial }
    }
    if (node.type === 'TemplateLiteral') {
      const quasis = node.quasis
      const exprs = node.expressions
      if (!Array.isArray(quasis) || !Array.isArray(exprs) || exprs.length === 0) return undefined
      const head = text(field(field(quasis[0], 'value'), 'cooked'))
      const base = head === '' ? evaluate(exprs[0]) : undefined
      const rest = text(field(field(quasis[1], 'value'), 'cooked')) ?? ''
      if (!base || !rest.startsWith('/')) return undefined
      // `${ROOT}/docs/${name}`: the literal part up to the next expression.
      const piece = exprs.length > 1 ? rest.slice(0, rest.lastIndexOf('/') + 1) : rest
      return { path: posix.join(base.path, piece), partial: exprs.length > 1 || base.partial }
    }
    return undefined
  }
  // Constants first, until no more are found (one may be made from another).
  const declarators = [...walk(program)].filter(
    (n) => n.type === 'VariableDeclarator' && isNode(n.id) && n.id.type === 'Identifier',
  )
  for (let round = 0; round < 4; round++) {
    let grew = false
    for (const d of declarators) {
      const name = text(field(d.id, 'name')) ?? ''
      const v = evaluate(d.init)
      if (!v || v.partial) continue
      const set = constants.get(name) ?? new Set<string>()
      if (!set.has(v.path)) {
        set.add(v.path)
        constants.set(name, set)
        grew = true
      }
    }
    if (!grew) break
  }
  // A path that is the start of another (`join(ROOT, 'docs')`) is where that one starts, not a read; nor is a
  // constant's, unless the constant is passed on its own to a function that is not about paths
  // (`readdirSync(DOCS)`, not `relative(PKG, file)`) or is where a command runs (`{ cwd: APP }`).
  const bases = new Set<unknown>()
  const inits = new Map<unknown, string>()
  for (const n of walk(program)) {
    if (n.type === 'CallExpression' && pathCall(n) && Array.isArray(n.arguments))
      bases.add(n.arguments[0])
    if (n.type === 'TemplateLiteral' && Array.isArray(n.expressions)) bases.add(n.expressions[0])
  }
  for (const d of declarators) inits.set(d.init, text(field(d.id, 'name')) ?? '')
  const used = new Set<string>()
  const refs = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) refs(item)
      return
    }
    if (!isNode(value)) return
    if (value.type === 'CallExpression' && Array.isArray(value.arguments)) {
      const callee = value.callee
      const fn = text(field(callee, 'name')) ?? text(field(field(callee, 'property'), 'name')) ?? ''
      if (!PATH_FUNCTIONS.has(fn))
        for (const arg of value.arguments)
          if (isNode(arg) && arg.type === 'Identifier') used.add(text(arg.name) ?? '')
    }
    // `{ cwd: APP }`: a command runs there (a build reads the app).
    if (
      value.type === 'Property' &&
      text(field(value.key, 'name')) === 'cwd' &&
      isNode(value.value)
    )
      if (value.value.type === 'Identifier') used.add(text(value.value.name) ?? '')
    for (const key of Object.keys(value)) if (key !== 'type') refs(value[key])
  }
  refs(program)
  const out: Parsed['paths'] = []
  for (const n of walk(program)) {
    const pathy =
      (n.type === 'CallExpression' && pathCall(n)) ||
      n.type === 'NewExpression' ||
      n.type === 'TemplateLiteral'
    if (!pathy || bases.has(n)) continue
    const name = inits.get(n)
    if (name !== undefined && !used.has(name)) continue
    const v = evaluate(n)
    if (v) out.push(v)
  }
  return out
}

/** Imports, dynamic imports, type imports, paths and strings of a script, from oxc's syntax tree. */
function parseScript(path: string, source: string): Parsed {
  const out: Parsed = { imports: [], lazy: [], types: [], paths: [], strings: [] }
  const { program, module } = parseSync(path, source)
  for (const i of module.staticImports) {
    // `import type { A }` and `import { type A }` alone are erased: a run never loads them.
    const typeOnly = i.entries.length > 0 && i.entries.every((e) => e.isType)
    ;(typeOnly ? out.types : out.imports).push(i.moduleRequest.value)
  }
  for (const e of module.staticExports)
    for (const entry of e.entries)
      if (entry.moduleRequest)
        (entry.isType ? out.types : out.imports).push(entry.moduleRequest.value)
  for (const d of module.dynamicImports) {
    const spec = /^(['"`])(.*)\1$/s.exec(
      source.slice(d.moduleRequest.start, d.moduleRequest.end),
    )?.[2]
    if (spec !== undefined) out.lazy.push(spec)
  }
  for (const n of walk(program)) {
    if (n.type === 'TSImportType') {
      const spec = literal(field(n.argument, 'literal') ?? n.argument)
      if (spec !== undefined) out.types.push(spec)
    }
    const s = literal(n)
    if (s !== undefined) out.strings.push(s)
  }
  out.paths = pathsOf(program, path)
  return out
}

/** A Rust file's string literals that name files from its folder or its crate (`include_str!`, fixtures). */
function rustStrings(source: string): string[] {
  return [...source.matchAll(/"((?:\\.|[^"\\\n])*)"/g)].map((m) => m[1] ?? '')
}

/** Where a script or a test may read files from: the strings in these are looked at as paths. */
const READERS = ['scripts/', 'e2e/', 'packages/fyrqo/spec/', 'packages/create-fyrqo/test/']
const reader = (path: string): boolean =>
  READERS.some((r) => path.startsWith(r)) || /^packages\/[^/]+\/test\//.test(path)
/** A string that is a path and nothing else. */
const PATHLIKE = /^(?:\.{1,2}\/)*\/?[\w@.\-[\]+]+(?:\/[\w@.\-[\]+]*)*$/
/** A string that is one of the package's specifiers: `#dom/loader`, `fyrqo/server`, `@fyrqo/dom`. */
const SPECIFIER = /^(?:#[a-z][\w/.-]*|fyrqo\/[\w/.-]+|@fyrqo\/[a-z][\w/.-]*)$/

// ---------------------------------------------------------------------------------------------------------------
// Resolving.

interface Resolver {
  /** A file, `dir/` for a folder; undefined for what is outside the repository (an installed package). */
  resolve(spec: string, from: string): string | undefined
  /** The `package.json` whose `imports` or `exports` map took a specifier. */
  manifestOf(spec: string, from: string): string | undefined
  /** A path of the repository as a file or a folder (`dir/`), when it is one. */
  probe(path: string): string | undefined
}

function resolver(files: Set<string>, packages: Map<string, string>, root: string): Resolver {
  const manifests = new Map<string, unknown>()
  const manifest = (dir: string): unknown => {
    if (!manifests.has(dir)) manifests.set(dir, readJson(join(root, dir, 'package.json')))
    return manifests.get(dir)
  }
  const dirs = new Set<string>()
  for (const f of files) for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) dirs.add(d)
  const probe = (base: string): string | undefined => {
    const p = posix.normalize(base).replace(/^\.\//, '').replace(/\/+$/, '')
    if (p.startsWith('..') || p === '' || p === '.') return undefined
    const tries = [
      p,
      ...['ts', 'tsx', 'js', 'mjs', 'json'].map((x) => `${p}.${x}`),
      ...['ts', 'tsx', 'js'].map((x) => `${p}/index.${x}`),
    ]
    if (/\.(m?js|jsx)$/.test(p))
      tries.push(p.replace(/\.(m?js|jsx)$/, '.ts'), p.replace(/\.(m?js|jsx)$/, '.tsx'))
    for (const t of tries) if (files.has(t)) return t
    return dirs.has(p) ? `${p}/` : undefined
  }
  /** The nearest folder at or above a file with a package.json. */
  const owner = (path: string): string => {
    for (let d = posix.dirname(path); ; d = posix.dirname(d)) {
      if (files.has(d === '.' ? 'package.json' : `${d}/package.json`)) return d
      if (d === '.') return '.'
    }
  }
  const pick = (target: unknown): string | undefined => {
    if (typeof target === 'string') return target
    for (const key of ['default', 'import', 'bun', 'types']) {
      const v = isRecord(target) ? pick(target[key]) : undefined
      if (v) return v
    }
    return undefined
  }
  /** A subpath through an `exports` or `imports` map, with `*` patterns. */
  const through = (map: unknown, key: string): string | undefined => {
    if (!isRecord(map)) return key === '.' ? pick(map) : undefined
    if (map[key] !== undefined) return pick(map[key])
    for (const [pattern, target] of Object.entries(map)) {
      const star = pattern.indexOf('*')
      if (star < 0) continue
      const [head, tail] = [pattern.slice(0, star), pattern.slice(star + 1)]
      if (key.startsWith(head) && key.endsWith(tail) && key.length >= head.length + tail.length) {
        const hit = pick(target)
        if (hit) return hit.replaceAll('*', key.slice(head.length, key.length - tail.length))
      }
    }
    return undefined
  }
  /** The package a bare specifier names, and the subpath: `fyrqo/server` → (`fyrqo`, `/server`). */
  const split = (spec: string): { dir: string; sub: string } | undefined => {
    // The names the areas had as packages (`@fyrqo/dom`, which the compiler emits) are `#dom` now.
    const parts = spec.split('/')
    const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? '')
    const dir = packages.get(name)
    return dir === undefined ? undefined : { dir, sub: spec.slice(name.length) }
  }
  const manifestOf = (raw: string, from: string): string | undefined => {
    if (raw.startsWith('#')) {
      const dir = owner(from)
      return dir === '.' ? 'package.json' : `${dir}/package.json`
    }
    if (raw.startsWith('@fyrqo/')) return manifestOf(`#${raw.slice(7)}`, 'packages/fyrqo/src/x.ts')
    const s = raw.startsWith('.') ? undefined : split(raw)
    return s ? (s.dir === '.' ? 'package.json' : `${s.dir}/package.json`) : undefined
  }
  const resolveSpec = (raw: string, from: string): string | undefined => {
    if (/^(https?:|data:|node:|bun:|cloudflare:)/.test(raw) || raw === '') return undefined
    const spec = raw.split('?')[0] ?? raw
    if (spec.startsWith('#')) {
      const dir = owner(from)
      const target = spec.length > 1 ? through(field(manifest(dir), 'imports'), spec) : undefined
      return target ? probe(posix.join(dir, target)) : undefined
    }
    if (spec.startsWith('@fyrqo/'))
      return resolveSpec(`#${spec.slice(7)}`, 'packages/fyrqo/src/x.ts')
    if (spec.startsWith('/')) return undefined
    if (spec.startsWith('.')) return probe(posix.join(posix.dirname(from), spec))
    const s = split(spec)
    if (!s) return undefined
    const exports = field(manifest(s.dir), 'exports')
    const target =
      exports === undefined
        ? s.sub
          ? `.${s.sub}`
          : (text(field(manifest(s.dir), 'main')) ?? 'index')
        : through(exports, `.${s.sub}`)
    return target ? probe(posix.join(s.dir, target)) : undefined
  }
  return { resolve: resolveSpec, manifestOf, probe }
}

/** The files of the workspace and its resolver: `fyrqo/server` → `packages/fyrqo/src/cli/server.ts`. */
export function workspace(root = ROOT): {
  files: string[]
  resolve: (spec: string, from: string) => string | undefined
} {
  const files = listFiles(root)
  const res = resolver(new Set(files), npmPackages(files, root), root)
  return { files, resolve: res.resolve }
}

// ---------------------------------------------------------------------------------------------------------------
// The registry.

/** The commands of the root package.json's scripts, each split at `&&`. */
function scripts(root: string): Record<string, string[][]> {
  const all = field(readJson(join(root, 'package.json')), 'scripts')
  const out: Record<string, string[][]> = {}
  if (isRecord(all))
    for (const [name, line] of Object.entries(all)) {
      const t = text(line)
      if (t) out[name] = t.split('&&').map((c) => c.trim().split(/\s+/))
    }
  return out
}

/** The filters and the flags of a `bun test <filters…> <flags…>` command. */
function bunTest(cmd: string[] | undefined): { filters: string[]; flags: string[] } {
  const args = cmd?.slice(2) ?? []
  const first = args.findIndex((a) => a.startsWith('-'))
  return first < 0
    ? { filters: args, flags: [] }
    : { filters: args.slice(0, first), flags: args.slice(first) }
}

/** The unit a unit-test file belongs to: its area of `fyrqo`, its package, or the script it tests. */
function testUnit(file: string): { id: string; root: string } {
  const inFyrqo = /^packages\/fyrqo\/test\/(.+)$/.exec(file)?.[1]
  if (inFyrqo) {
    const area = AREA_NAMES.find((a) => inFyrqo.startsWith(`${a}/`))
    if (area) return { id: `test:${area}`, root: `packages/fyrqo/test/${area}/` }
  }
  const pkg = /^packages\/([^/]+)\/test\//.exec(file)?.[1]
  if (pkg) return { id: `test:${pkg}`, root: `packages/${pkg}/test/` }
  const script = /^scripts\/(.+)\.test\.ts$/.exec(file)?.[1]
  if (script) return { id: `test:scripts/${script}`, root: file }
  return { id: `test:${posix.dirname(file)}`, root: `${posix.dirname(file)}/` }
}

/** Every unit the preflight can run, from package.json's scripts, the test files and the crates. */
export function units(files: string[], crateList: Crate[], root = ROOT): Record<string, UnitEntry> {
  const run = scripts(root)
  const out: Record<string, UnitEntry> = {}
  const bunRun = (name: string): string[] => ['bun', 'run', name]
  out.install = { kind: 'producer', job: 'main', cmd: ['bun', 'install', '--frozen-lockfile'] }
  out['gen-check'] = { kind: 'step', job: 'main', cmd: bunRun('gen:check'), inputs: 'everything' }
  out.lint = { kind: 'step', job: 'main', cmd: bunRun('lint'), inputs: 'biome' }
  out.typecheck = { kind: 'step', job: 'main', cmd: bunRun('typecheck'), inputs: 'typed' }
  // The runtime sources under the Workers types (`@cloudflare/workers-types`, as `wrangler types` gives an app), where
  // the DOM types differ from Bun's: `Response.json()` is `Promise<unknown>`.
  out['typecheck:workers'] = {
    kind: 'step',
    job: 'main',
    cmd: bunRun('typecheck:workers'),
    inputs: 'typed',
  }
  // The base commit is added when the preflight runs (it compares the branch with it).
  out['feature-docs'] = {
    kind: 'step',
    job: 'main',
    cmd: ['bun', 'scripts/feature-docs.ts'],
    inputs: 'everything',
  }

  // `bun test packages scripts`: Bun runs every test file whose path has one of the filters in it.
  const unit = bunTest(run.test?.[0])
  const tests = files.filter((f) => isTestFile(f) && unit.filters.some((p) => f.includes(p)))
  const groups = new Map<string, { root: string; tests: string[] }>()
  for (const f of tests) {
    const { id, root: r } = testUnit(f)
    const g = groups.get(id) ?? { root: r, tests: [] }
    g.tests.push(f)
    groups.set(id, g)
  }
  for (const [id, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const entry: UnitEntry = {
      kind: 'test',
      job: 'main',
      cmd: ['bun', 'test', ...unit.flags, ...g.tests.map((t) => `./${t}`)],
      roots: [g.root, ...RUNTIME_CONFIG],
      tests: g.tests,
      ...(READS_EVERYTHING[id] ? { inputs: 'everything' } : {}),
    }
    out[id] = entry
    // What an app runs, on the oldest Bun too. The repository's own scripts run on the one of package.json.
    if (!id.startsWith('test:scripts/'))
      out[id.replace('test:', 'oldest:')] = { ...entry, job: 'oldest' }
  }
  const stray = Object.keys(READS_EVERYTHING).filter((id) => !groups.has(id))
  if (stray.length) throw new Error(`READS_EVERYTHING names no unit test: ${stray.join(', ')}`)
  out.coverage = {
    kind: 'results',
    job: 'main',
    cmd: ['bun', 'scripts/coverage-check.ts'],
    roots: ['scripts/coverage-check.ts', 'bunfig.toml'],
    after: [...groups.keys()].sort(),
  }
  out.size = {
    kind: 'step',
    job: 'main',
    cmd: bunRun('size'),
    roots: [...(run.size?.[0]?.slice(1).filter((a) => a.endsWith('.ts')) ?? []), ...RUNTIME_CONFIG],
  }

  for (const c of crateList)
    out[`cargo-fmt:${c.name}`] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'fmt', '-p', c.name, '--check'],
      roots: [`${c.dir}/`, 'rustfmt.toml', 'Cargo.toml'],
      shallow: true,
    }
  for (const c of crateList)
    out[`clippy:${c.name}`] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'clippy', '-p', c.name, '--all-targets', '--', '-D', 'warnings'],
      roots: [`crate:${c.name}`],
    }
  for (const c of crateList)
    out[`cargo-test:${c.name}`] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', c.name],
      roots: [`crate:${c.name}`],
    }
  // The profiling build (`server.profile.heap`): dhat as the allocator, which no other unit compiles.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['memory-profile'] = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'memory-profile',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['memory-profile-test'] = {
      kind: 'step',
      job: 'rust',
      // With the CPU profiler, too: a server that has both must keep them apart.
      cmd: [
        'cargo',
        'test',
        '-p',
        'fyrqo-server',
        '--features',
        'memory-profile,cpu-profile',
        '--test',
        'ops',
      ],
      roots: ['crate:fyrqo-server'],
    }
  // The CPU profiler (`server.profile.cpu`): pprof, which no other unit compiles.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['cpu-profile'] = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'cpu-profile',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['cpu-profile-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo-server', '--features', 'cpu-profile', '--test', 'ops'],
      roots: ['crate:fyrqo-server'],
    }
  // The native WebTransport and WebRTC peers, which no other unit compiles.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out.transports = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'webtransport,webrtc',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['transports-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'test',
        '-p',
        'fyrqo-server',
        '--features',
        'webtransport,webrtc',
        '--lib',
        '--test',
        'webtransport',
      ],
      roots: ['crate:fyrqo-server'],
    }
  // The built-in plugins compiled out (RFC 0031 §1): the binary of an app that lists none, which no other unit builds.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['builtins-off'] = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo',
        '-p',
        'fyrqo-server',
        '--no-default-features',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo', 'crate:fyrqo-server'],
    }
  // HTTPS and HTTP/3 (`server.tls`): rustls and quinn, which no other unit compiles.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out.tls = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'tls',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['tls-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo-server', '--features', 'tls', '--lib', '--test', 'tls'],
      roots: ['crate:fyrqo-server'],
    }
  // The HTTP client behind `fetch` (RFC 0025), tested over HTTPS and HTTP/2 too: `tls` makes the certificates.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out.fetch = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'fetch,tls,beside',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['fetch-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo-server', '--features', 'fetch,tls', '--test', 'outbound'],
      roots: ['crate:fyrqo-server'],
    }
  // JavaScript beside the server (RFC 0046), with a real Bun.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['beside-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo-server', '--features', 'beside', '--test', 'beside'],
      roots: ['crate:fyrqo-server'],
    }
  // The test kit's hooks (`loadApp(root, { runtime: 'rust' })`), which no other unit compiles.
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['test-hooks'] = {
      kind: 'step',
      job: 'rust',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-server',
        '--features',
        'test',
        '--all-targets',
        '--',
        '-D',
        'warnings',
      ],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-server'))
    out['test-hooks-test'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo-server', '--features', 'test', '--test', 'test_hooks'],
      roots: ['crate:fyrqo-server'],
    }
  if (crateList.some((c) => c.name === 'fyrqo'))
    out['api-only-runtime'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'test', '-p', 'fyrqo', '--no-default-features', '--test', 'rpc'],
      roots: ['crate:fyrqo'],
    }
  const wasm = 'wasm32-unknown-unknown'
  if (crateList.some((c) => c.name === 'fyrqo'))
    out.wasm32 = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'build', '-p', 'fyrqo', '--target', wasm],
      roots: ['crate:fyrqo'],
    }
  if (crateList.some((c) => c.name === 'fyrqo-worker'))
    out['clippy-worker'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['cargo', 'clippy', '-p', 'fyrqo-worker', '--target', wasm, '--', '-D', 'warnings'],
      roots: ['crate:fyrqo-worker'],
    }
  // The Rust of the guide: its samples of Rust, and what the compiler makes of those in TypeScript.
  if (files.includes('scripts/guide-rust.ts'))
    out['guide-rust'] = {
      kind: 'step',
      job: 'rust',
      cmd: ['bun', 'scripts/guide-rust.ts'],
      roots: ['scripts/guide-rust.ts', ...RUNTIME_CONFIG],
    }
  // `e2e:rust`: one unit per example it compares, and one for `rust-parity-values.ts`, which needs none.
  for (const cmd of run['e2e:rust'] ?? []) {
    const [, script = '', app] = cmd
    const name = app ?? posix.basename(script, '.ts').replace('rust-parity-', '')
    const builds = app === undefined ? ['crate:fyrqo'] : [`app:${app}`, ...RUNTIME_CONFIG]
    out[`parity:${posix.basename(name)}`] = {
      kind: 'step',
      job: 'rust',
      cmd,
      roots: [script, ...builds],
    }
  }

  // `bun test e2e --timeout …`: one unit per test file.
  const e2e = bunTest(run.e2e?.[0])
  for (const f of files.filter((x) => isTestFile(x) && e2e.filters.some((p) => x.includes(p))))
    out[`e2e:${posix.basename(f).replace(/\.test\.[cm]?[jt]sx?$/, '')}`] = {
      kind: 'test',
      job: 'e2e',
      cmd: ['bun', 'test', ...e2e.flags, `./${f}`],
      roots: [f, ...RUNTIME_CONFIG],
      tests: [f],
    }
  // `e2e:runtimes`: an example built for a host and asked there. The adapters are imported by name, so all of the source.
  for (const [host, app] of Object.entries(HOSTS))
    out[`host:${host}`] = {
      kind: 'step',
      job: 'e2e',
      cmd: ['bun', 'e2e/runtimes/run.ts', host],
      roots: ['e2e/runtimes/', 'packages/fyrqo/src/', `app:${app}`, ...RUNTIME_CONFIG],
    }
  // The apps of the last release, with it and with this tree: what is packed, and the changesets that tell of it.
  out['last-release'] = {
    kind: 'step',
    job: 'e2e',
    cmd: ['bun', 'scripts/compare-release.ts'],
    roots: [
      'scripts/compare-release.ts',
      ...['src/', 'bin/', 'package.json', 'CHANGELOG.md'].map((path) => `packages/fyrqo/${path}`),
      'packages/create-fyrqo/CHANGELOG.md',
      '.changeset/',
      ...RUNTIME_CONFIG,
    ],
  }
  out.codeql = { kind: 'step', job: 'codeql', cmd: ['bun', 'scripts/codeql.ts'], inputs: 'scanned' }
  return out
}

/** Writes the registry from the code and the config. */
export function generate(root = ROOT, files = listFiles(root)): Registry {
  const fileSet = new Set(files)
  const crateList = crates(files, root)
  const npm = npmPackages(files, root)
  const packages = new Map<string, string>(npm)
  for (const c of crateList) packages.set(`crate ${c.name}`, c.dir)
  const packageOf = (path: string): string => {
    let best = text(field(readJson(join(root, 'package.json')), 'name')) ?? 'root'
    let length = -1
    for (const [name, dir] of packages)
      if (dir !== '.' && path.startsWith(`${dir}/`) && dir.length > length) {
        best = name
        length = dir.length
      }
    return best
  }

  // Areas: those of `fyrqo`, the crates, the examples, then the config's (which may add paths to one of those).
  const areas: Record<string, { about: string; paths: string[] }> = {}
  for (const area of Object.keys(FYRQO_AREAS))
    areas[area] = {
      about: `the ${area} area of fyrqo (scripts/areas.ts): its source and its tests`,
      paths: [`packages/fyrqo/src/${area}/`, `packages/fyrqo/test/${area}/`],
    }
  for (const c of crateList)
    areas[`crate ${c.name}`] = { about: `the ${c.name} crate`, paths: [`${c.dir}/`] }
  for (const f of files) {
    const example = /^examples\/([^/]+)\/package\.json$/.exec(f)?.[1]
    if (example)
      areas[`example ${example}`] = {
        about: `examples/${example}`,
        paths: [`examples/${example}/`],
      }
  }
  for (const [name, a] of Object.entries(AREAS)) {
    const derived = areas[name]
    areas[name] = derived ? { about: a.about, paths: [...derived.paths, ...a.paths] } : a
  }
  areas['not tested'] = {
    about: 'files no unit tests (NOT_TESTED in scripts/registry.config.ts)',
    paths: Object.keys(NOT_TESTED),
  }
  const areaOf = (path: string): string | undefined => {
    let best: string | undefined
    let length = -1
    for (const [area, a] of Object.entries(areas))
      for (const p of a.paths)
        if (matches(p, path) && p.length > length) {
          best = area
          length = p.length
        }
    return best
  }
  const unassigned = files.filter((f) => !areaOf(f))
  if (unassigned.length)
    throw new Error(
      `No area for ${unassigned.length} file(s): add their folder to AREAS (or NOT_TESTED, with why) in scripts/registry.config.ts:\n${unassigned.slice(0, 20).join('\n')}`,
    )
  const stale = Object.entries({
    ...AREAS,
    'not tested': { paths: Object.keys(NOT_TESTED) },
  }).flatMap(([name, a]) =>
    a.paths.filter((p) => !files.some((f) => matches(p, f))).map((p) => `${name}: ${p}`),
  )
  if (stale.length)
    throw new Error(`Paths in scripts/registry.config.ts that match no file:\n${stale.join('\n')}`)

  // Artifacts: the generators, the crates, the apps.
  const artifacts: Registry['artifacts'] = {}
  const generatedBy = new Map<string, string>()
  for (const [name, g] of Object.entries(GENERATED)) {
    const outs = files.filter(
      (f) =>
        g.out.some((o) => matches(o, f)) &&
        (!g.marker || readFileSync(join(root, f), 'utf8').includes(g.marker)),
    )
    const missing = [
      ...g.out.filter((o) => !o.includes('*') && !fileSet.has(o)),
      ...g.from.filter((f) => !f.endsWith('/') && !fileSet.has(f)),
    ]
    if (missing.length || outs.length === 0)
      throw new Error(
        `GENERATED "${name}" in scripts/registry.config.ts names what is not here: ${missing.join(', ') || g.out.join(', ')}`,
      )
    artifacts[`generated:${name}`] = { from: g.from }
    for (const o of outs) generatedBy.set(o, `generated:${name}`)
  }
  for (const c of crateList)
    artifacts[`crate:${c.name}`] = {
      from: [
        `${c.dir}/`,
        'Cargo.toml',
        'Cargo.lock',
        '.cargo/config.toml',
        ...c.deps.map((d) => `crate:${d}`),
      ].filter((f) => f.endsWith('/') || f.startsWith('crate:') || fileSet.has(f)),
    }
  const allCrates = crateList.map((c) => `crate:${c.name}`)
  const apps = appsOf(files)
  for (const app of apps) {
    const rust = files.some((f) => f.startsWith(`${app}/`) && posix.basename(f) === 'Cargo.toml')
    artifacts[`app:${app}`] = { from: [`${app}/`, ...APP_BUILD, ...(rust ? allCrates : [])] }
  }

  const res = resolver(fileSet, npm, root)
  const entries: Record<string, FileEntry> = {}
  const unresolved: string[] = []
  for (const f of files) {
    const area = areaOf(f) ?? ''
    const dir = posix.dirname(f)
    const entry: FileEntry = { module: dir }
    entries[f] = entry
    // A folder whose files are in more than one area is one module per area.
    const mixed = files.some((g) => posix.dirname(g) === dir && areaOf(g) !== area)
    if (mixed) entry.module = `${dir} (${area})`
    const by = generatedBy.get(f)
    if (by) entry.generatedBy = by
    const e = ext(f)
    const imports = new Set<string>()
    const lazy = new Set<string>()
    const types = new Set<string>()
    const reads = new Set<string>()
    if (['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].includes(e)) {
      const source = readFileSync(join(root, f), 'utf8')
      const p = parseScript(f, source)
      // The JSX of a `.tsx` file compiles to calls into `fyrqo/jsx-runtime` (tsconfig's `jsxImportSource`).
      if (e === 'tsx') p.imports.push('fyrqo/jsx-runtime')
      const add = (set: Set<string>, spec: string, strict: boolean): void => {
        const target = res.resolve(spec, f)
        if (target) set.add(target)
        else if (strict && /^\.\.?\//.test(spec)) unresolved.push(`${f}: ${spec}`)
        const manifest = target ? res.manifestOf(spec, f) : undefined
        if (manifest && manifest !== f) set.add(manifest)
      }
      for (const s of p.imports) add(imports, s, true)
      for (const s of p.lazy) add(lazy, s, false)
      for (const s of p.types) add(types, s, false)
      for (const s of p.strings) if (SPECIFIER.test(s)) add(lazy, s, false)
      const own = posix.dirname(f)
      const inside = (path: string): boolean =>
        own === path || own.startsWith(`${path}/`) || path === '.'
      for (const { path } of p.paths) {
        const target = res.probe(path)
        // The folder a file is in, or one above it, is where it starts from, not what it reads.
        if (target && !(target.endsWith('/') && inside(target.slice(0, -1)))) reads.add(target)
      }
      if (reader(f)) {
        for (const s of p.strings) {
          const t = s.trim()
          if (!PATHLIKE.test(t) || SPECIFIER.test(t) || /^[./]+$/.test(t)) continue
          // A string that starts with `/` is an address (`/docs/[...path]`), not a path of the repository.
          const tries = t.startsWith('.')
            ? [posix.join(own, t)]
            : t.includes('/') && !t.startsWith('/')
              ? [t]
              : []
          for (const x of tries) {
            const target = res.probe(x)
            if (target && !(target.endsWith('/') && inside(target.slice(0, -1)))) reads.add(target)
          }
        }
        if (RUNS_CARGO.test(source)) entry.cargo = true
        if (RUST_TOOLS.test(source)) entry.rust = true
      }
    } else if (e === 'rs') {
      const crate = crateList.find((c) => f.startsWith(`${c.dir}/`))
      for (const s of rustStrings(readFileSync(join(root, f), 'utf8'))) {
        if (!s.includes('/') || !PATHLIKE.test(s)) continue
        // `concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/x.json")` is from the crate's folder.
        const target = res.probe(
          s.startsWith('/') ? `${crate?.dir ?? '.'}${s}` : posix.join(dir, s),
        )
        if (target) reads.add(target)
      }
    }
    for (const set of [imports, lazy, types, reads]) set.delete(f)
    for (const x of imports) {
      lazy.delete(x)
      types.delete(x)
      reads.delete(x)
    }
    for (const x of lazy) {
      types.delete(x)
      reads.delete(x)
    }
    if (imports.size) entry.imports = [...imports].sort()
    if (lazy.size) entry.lazy = [...lazy].sort()
    if (types.size) entry.types = [...types].sort()
    if (reads.size) entry.reads = [...reads].sort()
  }
  if (unresolved.length)
    throw new Error(
      `Imports that name no file of the repository:\n${unresolved.slice(0, 20).join('\n')}`,
    )

  const modules: Record<string, ModuleEntry> = {}
  for (const f of files) {
    const id = entries[f]?.module ?? '.'
    modules[id] ??= { package: packageOf(f), area: areaOf(f) ?? '' }
  }
  const counts: Registry['areas'] = {}
  for (const [name, a] of Object.entries(areas))
    counts[name] = { about: a.about, modules: 0, files: 0 }
  for (const m of Object.values(modules)) {
    const a = counts[m.area]
    if (a) a.modules++
  }
  for (const f of files) {
    const a = counts[areaOf(f) ?? '']
    if (a) a.files++
  }
  return {
    about:
      'Generated by scripts/registry.ts from the code and scripts/registry.config.ts (`bun run gen`). Do not edit.',
    packages: sortKeys(Object.fromEntries(packages)),
    areas: counts,
    modules: sortKeys(modules),
    artifacts: sortKeys(artifacts),
    units: units(files, crateList, root),
    untested: NOT_TESTED,
    files: entries,
  }
}

const sortKeys = <T>(o: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))

/** The registry as text: one line per entry, so a review sees one line for each file, module or unit that changed. */
export function format(reg: Registry): string {
  const section = (name: string, o: Record<string, unknown>, last = false): string =>
    `  ${JSON.stringify(name)}: {\n${Object.entries(o)
      .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(',\n')}\n  }${last ? '' : ','}\n`
  return `{\n  "about": ${JSON.stringify(reg.about)},\n${section('packages', reg.packages)}${section('areas', reg.areas)}${section('modules', reg.modules)}${section('artifacts', reg.artifacts)}${section('units', reg.units)}${section('untested', reg.untested)}${section('files', reg.files, true)}}\n`
}

// ---------------------------------------------------------------------------------------------------------------
// Closures: what a unit depends on.

/** How a node was reached: the node before it and the kind of edge. */
export type Trail = Map<string, { from: string; edge: string }>

/** Everything a unit depends on, as file paths, with how each was reached (for `--affected`). */
export function closure(
  reg: Registry,
  id: string,
  files: string[] = Object.keys(reg.files),
): { files: Set<string>; trail: Trail } {
  const unit = reg.units[id]
  if (!unit) throw new Error(`No unit ${id} in the registry`)
  const trail: Trail = new Map()
  const seen = new Set<string>()
  const out = new Set<string>()
  const todo: string[] = []
  const apps = new Set(
    Object.keys(reg.artifacts).flatMap((a) => (a.startsWith('app:') ? [a.slice(4)] : [])),
  )
  const packages = new Set(Object.values(reg.packages))
  const push = (node: string, from: string, edge: string): void => {
    if (seen.has(node)) return
    seen.add(node)
    trail.set(node, { from, edge })
    todo.push(node)
  }
  const under = (prefix: string): string[] => files.filter((f) => f.startsWith(prefix))
  if (unit.inputs === 'everything') for (const f of files) push(f, id, 'everything')
  else if (unit.inputs === 'typed' || unit.inputs === 'scanned') {
    const extensions = unit.inputs === 'typed' ? TYPED : SCANNED
    for (const f of files) if (extensions.includes(ext(f))) push(f, id, 'input')
  } else if (unit.inputs === 'biome')
    for (const f of [...biomeFiles(files), 'biome.json']) push(f, id, 'input')
  for (const r of unit.roots ?? []) push(r, id, 'runs')
  for (const a of unit.after ?? [])
    for (const f of closure(reg, a, files).files) push(f, id, `after ${a}`)
  const follow = !unit.inputs && !unit.shallow
  while (todo.length) {
    const node = todo.pop() ?? ''
    if (/^(app|crate|generated):/.test(node)) {
      for (const f of reg.artifacts[node]?.from ?? []) push(f, node, 'built from')
      continue
    }
    if (node.endsWith('/')) {
      // A package's folder is what an app gets of it: not its tests.
      const tests = packages.has(node.slice(0, -1)) ? `${node}test/` : undefined
      for (const g of under(node)) if (!tests || !g.startsWith(tests)) push(g, node, 'in')
      // Reading an app's folder is building it.
      if (follow && apps.has(node.slice(0, -1))) push(`app:${node.slice(0, -1)}`, node, 'builds')
      continue
    }
    if (!reg.files[node]) continue
    out.add(node)
    const entry = reg.files[node]
    if (!follow || !entry) continue
    for (const t of entry.imports ?? []) push(t, node, 'imports')
    for (const t of entry.lazy ?? []) push(t, node, 'imports later')
    for (const t of entry.reads ?? []) push(t, node, 'reads')
    if (entry.generatedBy) push(entry.generatedBy, node, 'generated from')
    if (entry.cargo)
      for (const a of Object.keys(reg.artifacts))
        if (a.startsWith('crate:')) push(a, node, 'runs cargo on')
  }
  return { files: out, trail }
}

/** How a unit reaches a file: the file first, then each node up to the unit, as `a → b → c`. */
export function pathTo(trail: Trail, file: string, id: string): string {
  const chain: string[] = [file]
  for (let at = trail.get(file); at && at.from !== id && chain.length < 12; at = trail.get(at.from))
    chain.push(at.from)
  return chain.join(' → ')
}

/** The checked-in registry. */
export function load(root = ROOT): Registry {
  const parsed: unknown = readJson(join(root, REGISTRY_FILE))
  if (!isRegistry(parsed))
    throw new Error(`${REGISTRY_FILE} is not a registry: run \`bun run gen\``)
  return parsed
}

const isRegistry = (v: unknown): v is Registry =>
  isRecord(v) &&
  isRecord(v.files) &&
  isRecord(v.units) &&
  isRecord(v.artifacts) &&
  isRecord(v.modules)

if (import.meta.main && process.argv.includes('--usage')) {
  const { report, usage } = await import('./registry-usage.ts')
  console.log(report(usage(ROOT)))
} else if (import.meta.main) {
  const formatted = format(generate())
  // `--file=<path>`: check another copy (the tests check a stale one).
  const file = resolve(
    ROOT,
    process.argv.find((a) => a.startsWith('--file='))?.slice(7) ?? REGISTRY_FILE,
  )
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (process.argv.includes('--check')) {
    if (current !== formatted) {
      console.error(
        `${REGISTRY_FILE} is out of date: run \`bun run gen\` (or \`bun scripts/registry.ts\`) and commit it.`,
      )
      process.exit(1)
    }
  } else if (current !== formatted) writeFileSync(file, formatted)
}
