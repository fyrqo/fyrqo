/**
 * CycloneDX SBOMs (RFC 0018 §7): `fyrqo build --sbom` for an app, and `scripts/sbom.ts` for Fyrqo's own releases.
 *
 * Written here rather than with a generator package: the inputs are a package tree on disk (as Node resolves it,
 * so npm, pnpm, Bun and Yarn's node_modules all read the same), the lockfile's integrity hashes, and `cargo
 * metadata` with Cargo.lock for crates; the output is plain JSON. A generator would be a dependency of every app
 * for what is a walk over files that are already there.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { isRecord, record } from '#config/guards'

/** The CycloneDX specification the documents follow (`scripts/standards.ts` checks for a newer one). */
export const CYCLONEDX_VERSION = '1.7'

/** A digest of a component's published bytes. */
export interface Hash {
  alg: 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512'
  content: string
}

type License = { expression: string } | { license: { name: string } }

/** One CycloneDX component. */
export interface Component {
  'bom-ref': string
  type: 'application' | 'library'
  name: string
  version: string
  purl?: string
  /** `excluded`: a build tool (a devDependency), not part of what runs. */
  scope?: 'required' | 'excluded'
  licenses?: License[]
  hashes?: Hash[]
  properties?: { name: string; value: string }[]
}

/** Components, what each depends on (by `bom-ref`), and the ones the subject depends on directly. */
export interface Graph {
  components: Map<string, Component>
  edges: Map<string, Set<string>>
  roots: string[]
}

/** Which of the two builds has code of a component in it: a component carries one for each. */
export const bundleProperty = (build: 'client' | 'server') => ({
  name: 'fyrqo:bundle',
  value: build,
})

const emptyGraph = (): Graph => ({ components: new Map(), edges: new Map(), roots: [] })

const link = (g: Graph, from: string, to: string): void => {
  const set = g.edges.get(from) ?? new Set<string>()
  set.add(to)
  g.edges.set(from, set)
}

/** Package URL of an npm package: `pkg:npm/%40scope/name@1.0.0`. */
export function npmPurl(name: string, version: string): string {
  const slash = name.startsWith('@') ? name.indexOf('/') : -1
  const scope = slash > 0 ? `${encodeURIComponent(name.slice(0, slash))}/` : ''
  return `pkg:npm/${scope}${encodeURIComponent(name.slice(slash + 1))}@${encodeURIComponent(version)}`
}

/** Package URL of a crate on crates.io. */
export const cargoPurl = (name: string, version: string): string =>
  `pkg:cargo/${encodeURIComponent(name)}@${encodeURIComponent(version)}`

/** A license field as CycloneDX takes it: an SPDX expression, or a name when it is not one. */
export function licenses(field: string | undefined): License[] | undefined {
  if (!field) return undefined
  // Cargo's old `MIT/Apache-2.0` means either.
  const expression = field.replaceAll('/', ' OR ').trim()
  return /^[\w.+\-() ]+$/.test(expression) && !/SEE LICENSE/i.test(expression)
    ? [{ expression }]
    : [{ license: { name: field } }]
}

const SRI_ALGS: Record<string, Hash['alg']> = {
  sha1: 'SHA-1',
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
}

/** A lockfile's `integrity` (`sha512-<base64>`) as CycloneDX hashes (hex). */
export function sriHashes(integrity: string | undefined): Hash[] | undefined {
  const m = /^(sha\d+)-([A-Za-z0-9+/=]+)$/.exec(integrity ?? '')
  const alg = SRI_ALGS[m?.[1] ?? '']
  if (!alg || !m?.[2]) return undefined
  return [{ alg, content: Buffer.from(m[2], 'base64').toString('hex') }]
}

/** `name@version` → integrity, from a bun.lock or package-lock.json text. */
export function lockIntegrity(file: string, text: string): Map<string, string> {
  const found = new Map<string, string>()
  if (basename(file) === 'bun.lock') {
    // `"name": ["name@version", registry, { …meta }, "sha512-…"]`
    for (const entry of Object.values(record(record(Bun.JSONC.parse(text))?.packages) ?? {})) {
      if (!Array.isArray(entry)) continue
      const [id, ...rest] = entry
      const integrity = rest.find((v) => typeof v === 'string' && /^sha\d+-/.test(v))
      if (typeof id === 'string' && typeof integrity === 'string') found.set(id, integrity)
    }
    return found
  }
  // package-lock.json v2/v3: `"node_modules/a/node_modules/b": { version, integrity }`
  for (const [path, entry] of Object.entries(record(record(JSON.parse(text))?.packages) ?? {})) {
    const e = record(entry)
    const name = typeof e?.name === 'string' ? e.name : path.split('node_modules/').at(-1)
    if (name && typeof e?.version === 'string' && typeof e.integrity === 'string')
      found.set(`${name}@${e.version}`, e.integrity)
  }
  return found
}

/** The integrity hashes of the nearest bun.lock or package-lock.json at or above `dir` (a workspace's root). */
export function findLockIntegrity(dir: string): Map<string, string> {
  for (let d = dir; ; d = dirname(d)) {
    for (const name of ['bun.lock', 'package-lock.json']) {
      const file = join(d, name)
      if (existsSync(file)) return lockIntegrity(file, readFileSync(file, 'utf8'))
    }
    if (dirname(d) === d) return new Map()
  }
}

/** The fields of a package.json an SBOM uses. */
export interface Manifest {
  name: string
  version: string
  /** Without a version of its own it was never published: a workspace package. */
  local?: true
  license?: string
  dependencies: string[]
  devDependencies: string[]
}

/** The package.json in `dir`, if it has the fields that it `needs`. */
export function readManifest(
  dir: string,
  needs: readonly ('name' | 'version')[] = [],
): Manifest | undefined {
  const file = join(dir, 'package.json')
  if (!existsSync(file)) return undefined
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(json) || needs.some((field) => typeof json[field] !== 'string')) return undefined
  const keys = (field: string): string[] => Object.keys(record(json[field]) ?? {})
  return {
    name: typeof json.name === 'string' ? json.name : basename(dir),
    ...(typeof json.version === 'string'
      ? { version: json.version }
      : { version: '0.0.0', local: true }),
    ...(typeof json.license === 'string' ? { license: json.license } : {}),
    // Peers and optional ones are listed when installed; a missing one is skipped by the walk.
    dependencies: [
      ...new Set([
        ...keys('dependencies'),
        ...keys('optionalDependencies'),
        ...keys('peerDependencies'),
      ]),
    ],
    devDependencies: keys('devDependencies'),
  }
}

/** Where `name` resolves from `dir` as Node looks it up (`node_modules` here, then in each parent), real path. */
export function resolvePackage(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    if (dirname(dir) === dir) return undefined
  }
}

const npmRef = (m: { name: string; version: string }): string => `npm:${m.name}@${m.version}`

function npmComponent(
  m: Manifest,
  scope: Component['scope'],
  integrity: Map<string, string>,
): Component {
  const lic = licenses(m.license)
  const hashes = sriHashes(integrity.get(`${m.name}@${m.version}`))
  return {
    'bom-ref': npmRef(m),
    type: 'library',
    name: m.name,
    version: m.version,
    // The address of a published package.
    ...(m.local ? {} : { purl: npmPurl(m.name, m.version) }),
    ...(scope ? { scope } : {}),
    ...(lic ? { licenses: lic } : {}),
    ...(hashes ? { hashes } : {}),
  }
}

/**
 * The npm packages the package in `dir` depends on, as installed: its dependencies (scope `required`), then, with
 * `dev`, its devDependencies (scope `excluded`, unless a dependency also reaches them).
 */
export function npmGraph(
  dir: string,
  options: {
    dev?: boolean
    integrity?: Map<string, string>
    /** Hears of each package and its folder. `false` leaves it out, with what only it brings in. */
    found?: (manifest: Manifest, at: string) => boolean
  } = {},
): Graph {
  const g = emptyGraph()
  const subject = readManifest(dir)
  if (!subject) return g
  const integrity = options.integrity ?? findLockIntegrity(dir)
  const seen = new Map<string, string>()
  const walk = (names: string[], scope: NonNullable<Component['scope']>): void => {
    const queue: { name: string; from: string; parent?: string }[] = names.map((name) => ({
      name,
      from: dir,
    }))
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]
      if (!item) continue
      const at = resolvePackage(item.name, item.from)
      // Not installed: an optional or peer dependency nobody asked for (or an install that is incomplete).
      if (!at) continue
      let ref = seen.get(at)
      if (!ref) {
        const m = readManifest(at)
        if (!m || options.found?.(m, at) === false) continue
        ref = npmRef(m)
        seen.set(at, ref)
        if (!g.components.has(ref)) g.components.set(ref, npmComponent(m, scope, integrity))
        for (const name of m.dependencies) queue.push({ name, from: at, parent: ref })
      }
      if (item.parent) link(g, item.parent, ref)
      else if (!g.roots.includes(ref)) g.roots.push(ref)
    }
  }
  walk(subject.dependencies, 'required')
  if (options.dev) walk(subject.devDependencies, 'excluded')
  return g
}

/** A package's own folder in `node_modules`, or any folder outside: not `rxjs/operators`, whose package.json has a name. */
const isPackageFolder = (dir: string): boolean => {
  const inside = dir.split(sep).join('/').split('/node_modules/').slice(1).at(-1)
  return inside === undefined || inside.split('/').length === (inside.startsWith('@') ? 2 : 1)
}

/** The package that owns `file`: the nearest package.json above it that names one. */
function owner(file: string, cache: Map<string, Manifest | null>): Manifest | undefined {
  const passed: string[] = []
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const known = cache.get(dir)
    const m =
      known === undefined
        ? (readManifest(dir, isPackageFolder(dir) ? ['name'] : ['name', 'version']) ?? null)
        : known
    passed.push(dir)
    if (m || dirname(dir) === dir) {
      for (const d of passed) cache.set(d, m)
      return m ?? undefined
    }
  }
}

/**
 * Marks the packages whose files one of the builds bundled, from the bundler's inputs (absolute paths). A package
 * in the bundle that the tree does not list (Fyrqo's own runtime, one that another package brought in) is added.
 * Returns the packages marked, as `name@version`, the subject's own files left out.
 */
export function markBundled(
  g: Graph,
  files: readonly string[],
  subject: string,
  build: 'client' | 'server',
): string[] {
  const cache = new Map<string, Manifest | null>()
  const marked = new Set<string>()
  const property = bundleProperty(build)
  for (const file of files) {
    const m = owner(file, cache)
    if (!m || npmRef(m) === subject) continue
    const ref = npmRef(m)
    let c = g.components.get(ref)
    if (!c) {
      c = npmComponent(m, 'required', new Map())
      g.components.set(ref, c)
      g.roots.push(ref)
    }
    // Bundled code runs, whatever the package.json said.
    c.scope = 'required'
    if (!c.properties?.some((p) => p.name === property.name && p.value === property.value))
      c.properties = [...(c.properties ?? []), property]
    marked.add(`${m.name}@${m.version}`)
  }
  return [...marked].sort()
}

/** `name@version` → sha256, from a Cargo.lock text. */
export function cargoChecksums(lock: string): Map<string, string> {
  const found = new Map<string, string>()
  const parsed: unknown = Bun.TOML.parse(lock)
  const packages = isRecord(parsed) && Array.isArray(parsed.package) ? parsed.package : []
  for (const p of packages) {
    const e = record(p)
    if (
      typeof e?.name === 'string' &&
      typeof e.version === 'string' &&
      typeof e.checksum === 'string'
    )
      found.set(`${e.name}@${e.version}`, e.checksum)
  }
  return found
}

interface CargoPackage {
  id: string
  name: string
  version: string
  license?: string
  source?: string
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/**
 * The crates `root` (a package id; `cargo metadata`'s `resolve.root` when left out) is built from, from `cargo
 * metadata --format-version 1` and the Cargo.lock checksums. Dev-dependencies are left out; build-dependencies
 * stay (they run while it is built). Every platform's dependencies are listed, not only the host's.
 */
export function cargoGraph(metadata: unknown, lock = '', root?: string): Graph {
  const g = emptyGraph()
  const meta = record(metadata)
  const packages = new Map<string, CargoPackage>()
  for (const p of list(meta?.packages)) {
    const e = record(p)
    const id = str(e?.id)
    const name = str(e?.name)
    const version = str(e?.version)
    if (!id || !name || !version) continue
    const license = str(e?.license)
    const source = str(e?.source)
    packages.set(id, {
      id,
      name,
      version,
      ...(license ? { license } : {}),
      ...(source ? { source } : {}),
    })
  }
  const deps = new Map<string, string[]>()
  for (const n of list(record(meta?.resolve)?.nodes)) {
    const node = record(n)
    const id = str(node?.id)
    if (!id) continue
    const kept = list(node?.deps).flatMap((d) => {
      const dep = record(d)
      const pkg = str(dep?.pkg)
      const kinds = list(dep?.dep_kinds).map((k) => record(k)?.kind)
      // No kinds listed (an old cargo): a normal dependency.
      return pkg && (kinds.length === 0 || kinds.some((k) => k !== 'dev')) ? [pkg] : []
    })
    deps.set(id, kept)
  }
  const start = root ?? str(record(meta?.resolve)?.root)
  if (!start) return g
  const sums = cargoChecksums(lock)
  const ref = (p: CargoPackage): string => `cargo:${p.name}@${p.version}`
  const queue = [start]
  const seen = new Set(queue)
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (id === undefined) continue
    const from = id === start ? undefined : packages.get(id)
    for (const depId of deps.get(id) ?? []) {
      const p = packages.get(depId)
      if (!p) continue
      if (from) link(g, ref(from), ref(p))
      else if (!g.roots.includes(ref(p))) g.roots.push(ref(p))
      if (seen.has(depId)) continue
      seen.add(depId)
      queue.push(depId)
      const lic = licenses(p.license)
      const sum = sums.get(`${p.name}@${p.version}`)
      g.components.set(ref(p), {
        'bom-ref': ref(p),
        type: 'library',
        name: p.name,
        version: p.version,
        // Only crates.io crates have a registry address; a path or git crate is named alone.
        ...(p.source?.startsWith('registry+') ? { purl: cargoPurl(p.name, p.version) } : {}),
        scope: 'required',
        ...(lic ? { licenses: lic } : {}),
        ...(sum ? { hashes: [{ alg: 'SHA-256', content: sum }] } : {}),
      })
    }
  }
  return g
}

/** `cargo metadata` of the crate at `manifest`, and its Cargo.lock. `offline`: after a build, nothing to fetch. */
export function readCargo(
  cargo: string,
  manifest: string,
  offline = true,
): { metadata: unknown; lock: string } {
  const args = ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest]
  const r = Bun.spawnSync([cargo, ...args, ...(offline ? ['--offline'] : [])], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (r.exitCode !== 0) throw new Error(`cargo metadata failed:\n${r.stderr.toString()}`)
  const metadata: unknown = JSON.parse(r.stdout.toString())
  const workspace = str(record(metadata)?.workspace_root) ?? dirname(manifest)
  const lockFile = join(workspace, 'Cargo.lock')
  return { metadata, lock: existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : '' }
}

/** The SHA-256 of a file, as a CycloneDX hash. */
export const fileHash = (file: string): Hash => ({
  alg: 'SHA-256',
  content: new Bun.CryptoHasher('sha256').update(readFileSync(file)).digest('hex'),
})

/** The document's time: `SOURCE_DATE_EPOCH` when set (a rebuild then writes the same bytes), else now. */
export function sbomTime(env: Record<string, string | undefined> = process.env): string {
  const epoch = Number(env.SOURCE_DATE_EPOCH)
  return new Date(Number.isFinite(epoch) && env.SOURCE_DATE_EPOCH ? epoch * 1000 : Date.now())
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
}

/** What a document describes, what it is made of and who wrote it. */
export interface SbomInput {
  /** The subject: the app, package or crate. */
  component: Component
  graphs: Graph[]
  /** Components the subject contains besides its dependencies (an app's server binary), and theirs. */
  parts?: { component: Component; dependsOn: string[] }[]
  /** What made the document and the subject. */
  tools: { name: string; version: string }[]
  timestamp: string
}

/** Two graphs' entry for one package: `required` wins over `excluded`, properties are kept from both. */
function merge(a: Component, b: Component): Component {
  const properties = [...(a.properties ?? [])]
  for (const p of b.properties ?? [])
    if (!properties.some((q) => q.name === p.name && q.value === p.value)) properties.push(p)
  const scope = a.scope === 'required' || b.scope === 'required' ? 'required' : a.scope
  return { ...b, ...a, ...(scope ? { scope } : {}), ...(properties.length ? { properties } : {}) }
}

/** A CycloneDX JSON document. Sorted throughout, with a serial number derived from the content: same input, same bytes. */
export function cycloneDx(input: SbomInput): Record<string, unknown> {
  const components = new Map<string, Component>()
  const edges = new Map<string, Set<string>>()
  const subject = input.component['bom-ref']
  const direct = new Set<string>()
  for (const g of input.graphs) {
    for (const [ref, c] of g.components) {
      const had = components.get(ref)
      components.set(ref, had ? merge(had, c) : c)
    }
    for (const [ref, to] of g.edges) edges.set(ref, new Set([...(edges.get(ref) ?? []), ...to]))
    for (const r of g.roots) direct.add(r)
  }
  for (const part of input.parts ?? []) {
    components.set(part.component['bom-ref'], part.component)
    edges.set(part.component['bom-ref'], new Set(part.dependsOn))
    direct.add(part.component['bom-ref'])
  }
  edges.set(subject, direct)
  const refs = [...components.keys()].sort()
  const dependencies = [subject, ...refs].map((ref) => ({
    ref,
    dependsOn: [...(edges.get(ref) ?? [])].sort(),
  }))
  const body = {
    metadata: {
      timestamp: input.timestamp,
      tools: { components: input.tools.map((tool) => ({ type: 'application', ...tool })) },
      component: input.component,
    },
    components: refs.flatMap((r) => components.get(r) ?? []),
    dependencies,
  }
  const digest = new Bun.CryptoHasher('sha256').update(JSON.stringify(body)).digest('hex')
  // An RFC 9562 version 8 UUID (custom): 122 bits of the content's digest.
  const variant = ((Number.parseInt(digest.slice(16, 17), 16) & 0x3) | 0x8).toString(16)
  const uuid = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`
  return {
    $schema: `http://cyclonedx.org/schema/bom-${CYCLONEDX_VERSION}.schema.json`,
    bomFormat: 'CycloneDX',
    specVersion: CYCLONEDX_VERSION,
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    ...body,
  }
}

/** What `fyrqo build --sbom` knows about the build. */
export interface AppSbomInput {
  root: string
  /** The file it writes. */
  file: string
  /** Every file the browser build bundled (absolute paths). */
  clientInputs: string[]
  /** Every file whose code is in the server's bundle, or beside it (absolute paths). */
  serverInputs: string[]
  /** The Rust server binary and its crate, when the build made one. */
  rust?: { binary: string; metadata: unknown; lock: string }
  fyrqoVersion: string
  timestamp?: string
}

/**
 * Writes the app's SBOM: its npm dependencies as installed (devDependencies that are in no bundle as `excluded`), the
 * packages in the browser build and in the server marked with `fyrqo:bundle`, and the Rust server binary with the
 * crates it is built from. Returns the packages in the browser build.
 */
export function writeAppSbom(input: AppSbomInput): string[] {
  const app = readManifest(input.root)
  const name = app?.name ?? basename(input.root)
  const version = app?.version ?? '0.0.0'
  const subject: Component = {
    'bom-ref': npmRef({ name, version }),
    type: 'application',
    name,
    version,
    ...(app?.license ? { licenses: licenses(app.license) ?? [] } : {}),
  }
  const npm = npmGraph(input.root, { dev: true })
  const client = markBundled(npm, input.clientInputs, subject['bom-ref'], 'client')
  markBundled(npm, input.serverInputs, subject['bom-ref'], 'server')
  const graphs = [npm]
  const parts: SbomInput['parts'] = []
  if (input.rust) {
    const cargo = cargoGraph(input.rust.metadata, input.rust.lock)
    graphs.push({ ...cargo, roots: [] })
    parts.push({
      component: {
        'bom-ref': `binary:${basename(input.rust.binary)}`,
        type: 'application',
        name: basename(input.rust.binary),
        version,
        hashes: [fileHash(input.rust.binary)],
      },
      dependsOn: cargo.roots,
    })
  }
  const doc = cycloneDx({
    component: subject,
    graphs,
    parts,
    tools: [{ name: 'fyrqo', version: input.fyrqoVersion }],
    timestamp: input.timestamp ?? sbomTime(),
  })
  writeFileSync(input.file, `${JSON.stringify(doc, null, 2)}\n`)
  return client
}
