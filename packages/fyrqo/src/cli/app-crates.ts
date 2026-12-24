/**
 * The crates an app is made of, as cargo puts them together: the one in `backend.crate`, the one in the project's root,
 * the members of their workspaces, and what these use by `path`. And the features that cargo compiles each one with.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { record } from '#config/guards'
import { holds, type RustTarget, WASM_TARGET } from './rust-source.ts'

/** A crate that another one uses. */
interface Dependency {
  name: string
  /** Its folder, when it is used by `path`. */
  dir: string | undefined
  features: string[]
  optional: boolean
}

/** What a `Cargo.toml` says of its crate. */
interface Manifest {
  /** The package's name. None in the manifest of a workspace alone. */
  name: string | undefined
  /** The library's file, and the library's name in code. */
  lib: string
  ident: string
  /** A crate of procedural macros: it runs in the compiler, and has nothing an app could call. */
  macros: boolean
  members: string[]
  exclude: string[]
  /** Each feature with what it asks for. */
  features: Map<string, string[]>
  dependencies: Dependency[]
}

export interface AppCrate extends Manifest {
  dir: string
  /** The features it is compiled with. */
  on: Set<string>
  /** Whether it is `backend.crate`, the project's own or a member of their workspaces. Else these use it by `path`. */
  own: boolean
  /** Whether it is `backend.crate`, a member of its workspace, or something these use. */
  backend: boolean
}

/** Fyrqo's own crates, which an app may use by `path` too. */
const FYRQO = /^fyrqo(?:-(?:macros|server|tauri|worker))?$/

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

function readToml(dir: string): Record<string, unknown> | undefined {
  const file = join(dir, 'Cargo.toml')
  if (!existsSync(file)) return undefined
  try {
    return record(Bun.TOML.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : e}`)
  }
}

/** The dependencies that a crate's workspace has for its members, and the folder they are relative to. */
function inherited(dir: string, named: unknown) {
  // The workspace is in a folder above the crate, or where the crate says.
  for (let root = typeof named === 'string' ? resolve(dir, named) : dir; ; root = dirname(root)) {
    const workspace = record(readToml(root)?.workspace)
    if (workspace || root === dirname(root))
      return { root, dependencies: record(workspace?.dependencies) ?? {} }
  }
}

/** Whether `[target.<key>.dependencies]` counts in a build for `target`: a `cfg(…)`, or the name of a target. */
function counts(key: string, target: RustTarget | undefined): boolean {
  const [, condition] = /^cfg\(([\s\S]*)\)$/.exec(key.trim()) ?? []
  if (condition !== undefined) return holds(condition, { target }) !== false
  return target === undefined || (key === WASM_TARGET) === (target === 'wasm')
}

function dependencies(
  dir: string,
  toml: Record<string, unknown>,
  target: RustTarget | undefined,
): Dependency[] {
  const tables = [toml.dependencies]
  for (const [key, table] of Object.entries(record(toml.target) ?? {}))
    if (counts(key, target)) tables.push(record(table)?.dependencies)
  const uses = tables.flatMap((table) =>
    Object.entries(record(table) ?? {}).map(([name, how]) => ({ name, own: record(how) ?? {} })),
  )
  const workspace = uses.some(({ own }) => own.workspace === true)
    ? inherited(dir, record(toml.package)?.workspace)
    : undefined
  const defaults = (table: Record<string, unknown>) =>
    table['default-features'] ?? table.default_features
  return uses.map(({ name, own }) => {
    const from = own.workspace === true ? workspace : undefined
    const said = from ? (record(from.dependencies[name]) ?? {}) : own
    const all = defaults(said) !== false || (from !== undefined && defaults(own) === true)
    return {
      name,
      dir: typeof said.path === 'string' ? resolve(from?.root ?? dir, said.path) : undefined,
      features: [...(all ? ['default'] : []), ...list(said.features), ...list(own.features)],
      optional: own.optional === true,
    }
  })
}

/** Each feature with what it asks for. An optional dependency is a feature too, unless one names it as `dep:x`. */
function featuresOf(toml: Record<string, unknown>, uses: Dependency[]): Map<string, string[]> {
  const written = Object.entries(record(toml.features) ?? {})
  const features = new Map(written.map(([name, asks]) => [name, list(asks)]))
  const named = new Set([...features.values()].flat())
  for (const { name, optional } of uses)
    if (optional && !features.has(name) && !named.has(`dep:${name}`))
      features.set(name, [`dep:${name}`])
  return features
}

function readManifest(dir: string, target: RustTarget | undefined): Manifest | undefined {
  const toml = readToml(dir)
  if (!toml) return undefined
  const { name } = record(toml.package) ?? {}
  const lib = record(toml.lib) ?? {}
  const uses = dependencies(dir, toml, target)
  const pkg = typeof name === 'string' ? name : undefined
  return {
    name: pkg,
    lib: join(dir, typeof lib.path === 'string' ? lib.path : 'src/lib.rs'),
    ident: typeof lib.name === 'string' ? lib.name : (pkg ?? '').replace(/-/g, '_'),
    macros: lib['proc-macro'] === true || lib.proc_macro === true,
    /** `["crates/*", "server"]`. */
    members: list(record(toml.workspace)?.members),
    /** `["crates/tools"]`: folders. */
    exclude: list(record(toml.workspace)?.exclude),
    features: featuresOf(toml, uses),
    dependencies: uses,
  }
}

/** The folders of a workspace's members. As for cargo, `exclude` takes back what a pattern matched, and no name. */
function memberDirs(root: string, { members, exclude }: Manifest): string[] {
  const isIn = (dir: string, folders: readonly string[]): boolean =>
    folders.some((folder) => `${dir}${sep}`.startsWith(`${resolve(root, folder)}${sep}`))
  const matching = (member: string): string[] => {
    const manifests = new Bun.Glob(`${member}/Cargo.toml`)
    return [...manifests.scanSync({ cwd: root, followSymlinks: true })].map(dirname).sort()
  }
  const dirs = members.flatMap((m) => (/[*?[]/.test(m) ? matching(m) : [m]))
  return dirs.map((d) => resolve(root, d)).filter((d) => isIn(d, members) || !isIn(d, exclude))
}

/** Turns features of a crate on, and what these ask for in turn. False when they all were. */
function turnOn({ on, features }: AppCrate, asked: readonly string[]): boolean {
  const before = on.size
  for (const feature of asked) on.add(feature)
  // The loop goes on to what it adds on the way.
  for (const feature of on) {
    for (const next of features.get(feature) ?? []) on.add(next)
    // `x/feature` takes in the optional crate `x` too, where `x?/feature` waits for something else to.
    const [, dependency] = /^([\w-]+)\/./.exec(feature) ?? []
    if (dependency === undefined) continue
    on.add(`dep:${dependency}`)
    if (features.has(dependency)) on.add(dependency)
  }
  return on.size > before
}

/** The features that a crate asks of its dependency `name` with features of its own: `name/feature`. */
const passedOn = (crate: AppCrate, name: string): string[] =>
  [...crate.on].flatMap((feature) => {
    const [, dependency, its] = /^([\w-]+)\??\/(.+)$/.exec(feature) ?? []
    return dependency === name && its !== undefined ? [its] : []
  })

/**
 * The app's crates in a build for `target`, or in any build: its own first, then what these use by `path`. Each has the
 * features that cargo gives it: the default ones when it is the app's own, and what every crate that uses it asks for.
 */
export function appCrates(root: string, crateDir: string, target?: RustTarget): AppCrate[] {
  const crates = new Map<string, AppCrate>()
  const used = new Set<AppCrate>()
  const open = (dir: string, own: boolean, backend: boolean): AppCrate | undefined => {
    const known = crates.get(dir)
    if (known) {
      known.own ||= own
      return known
    }
    const manifest = readManifest(dir, target)
    if (!manifest || (!own && (!manifest.name || FYRQO.test(manifest.name)))) return undefined
    const crate = { ...manifest, dir, on: new Set<string>(), own, backend }
    crates.set(dir, crate)
    return crate
  }
  const use = (crate: AppCrate, asked: readonly string[]): void => {
    const more = turnOn(crate, asked)
    // What a crate of macros needs is for the compiler too.
    if ((used.has(crate) && !more) || crate.macros) return
    used.add(crate)
    for (const { name, dir, features, optional } of crate.dependencies) {
      if (dir === undefined || (optional && !crate.on.has(`dep:${name}`))) continue
      const next = open(dir, false, crate.backend)
      if (next) use(next, [...features, ...passedOn(crate, name)])
    }
  }
  const take = (base: string, backend: boolean): void => {
    const first = open(base, true, backend)
    if (!first) return
    const members = memberDirs(base, first).flatMap((dir) => open(dir, true, backend) ?? [])
    for (const crate of [first, ...members]) use(crate, ['default'])
  }
  take(resolve(root, crateDir), true)
  take(resolve(root), false)
  return [...crates.values()].sort((a, b) => Number(b.own) - Number(a.own))
}

/** The folders of the app's crates (`appCrates`), and of the workspaces they are in. */
export const crateDirs = (root: string, crateDir: string, target?: RustTarget): string[] =>
  appCrates(root, crateDir, target).map((crate) => crate.dir)
