/**
 * Rust crates as dependencies of TS code. Functions marked `#[fyrqo::export]` are imported
 * with `import { f } from 'rust:crate'`:
 * - dev and the TS runtime (Bun, Node, Deno) call them through a Node-API addon,
 * - edge targets (`serverTarget: 'browser'`) through a Wasm build of the same crates,
 * - the Rust runtime calls them directly (compiled TS links the crate).
 * Arguments and results are JSON (serde), so the calls behave the same everywhere.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { REQUEST, wrappersOf } from '#compiler/rust-exports'
import { API_WRAPPER_PREFIX, EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import { scriptJson } from '#config/text'
import { ENDPOINT_METHODS } from '#router/rules'
import { type AppCrate, appCrates } from './app-crates.ts'
import type { ResolvedConfig } from './config.ts'
import {
  attributesBefore,
  type DataType,
  dataFields,
  dataRef,
  isBuilt,
  leadingAttrs,
  matching,
  readable,
  scanDataTypes,
  serdeItems,
  splitTop,
} from './data-types.ts'
import { ADDON_DEPENDENCIES, ADDON_LIB, addonLoader } from './rust-addon.ts'
import { type RustHalf, type RustHalfSource, readRustHalves, rustHalves } from './rust-plugins.ts'
import { wantsRequest } from './rust-results.ts'
import {
  functionAt,
  type Marked,
  RUST_MARKS,
  type RustTarget,
  readRust,
  structAt,
  textOf,
} from './rust-source.ts'
import { wasmLoader } from './rust-wasm.ts'

export interface RustParam {
  name: string
  rust: string
}

export interface RustExport {
  /** Crate import name (`rust:<crate>`), the package name with `-` as `_`. */
  crate: string
  name: string
  /** Path of the generated JSON wrapper, e.g. `crypto::hash::__fyrqo_export_hash`. */
  wrapper: string
  params: RustParam[]
  /** Return type as written (`String`, `Result<User, Error>`...), `()` if none. */
  ret: string
  async: boolean
  file: string
  /** HTTP endpoints opt in with `#[fyrqo::api(GET, "/items/[id]")]`. */
  api?: { method: string; path: string; status?: number }
  /** An endpoint that is called with the request it answers: its other wrapper, and whether it takes the request. */
  request?: { wrapper: string; takes: boolean }
  /** `#[fyrqo::before]` / `#[fyrqo::after]`: a hook, named in a `before` or `after` list (RFC 0019 §6). */
  hook?: 'before' | 'after'
}

export interface RustStruct {
  name: string
  /** `missing`: a body can go without it. `skipIf`: an answer can. `optional`: either, as TypeScript has one type. */
  fields: { name: string; rust: string; optional: boolean; missing: boolean; skipIf: boolean }[]
  /** What serde does to it that a contract can't say: `#[serde(flatten)]`. */
  custom?: string
  /** The same for a body alone. */
  customBody?: string
  /** `#[serde(deny_unknown_fields)]` */
  strict?: boolean
}

/** Cloudflare Worker entries a crate defines (RFC 0003 §7), as paths from the crate root. */
export interface WorkerEntries {
  /** `#[fyrqo::scheduled]`: the Cron Trigger handler (one per app). */
  scheduled: string[]
  /** `#[fyrqo::queue("name")]`: a queue's consumer. */
  queues: { queue: string; path: string }[]
  /** `#[durable_object]` / `#[worker::durable_object]` structs: classes the Worker exports. */
  objects: { name: string; path: string }[]
}

export interface CrateInfo {
  /** Package name from Cargo.toml. */
  package: string
  /** Import name: `rust:<ident>`. */
  ident: string
  dir: string
  /** Whether it is `backend.crate`, a member of its workspace, or a crate that these use. */
  backend: boolean
  /** The features the app's own crates use it with, for one that they only use by `path`. */
  features?: string[]
  exports: RustExport[]
  structs: RustStruct[]
  /** `#[derive(fyrqo::Data)]` types: their exact TS (the derive's `ts()`). */
  data: DataType[]
  worker: WorkerEntries
  /** `#[fyrqo::plugin]` functions (RFC 0031): the plugins' Rust halves. */
  plugins?: RustHalf[]
  /** `#[fyrqo::codec("type")]` types: body codecs the Rust server registers (RFC 0031 §6). */
  codecs: { type: string; path: string }[]
  /** What each of Fyrqo's attributes stands on, `api item` (`foundList`). */
  marks: string[]
}

/** What is beside a library at the top of its crate, and no part of it. */
const NOT_THE_LIBRARY = /^(?:target|node_modules|tests|benches|examples|build\.rs)(?:[\\/]|$)/

/** The Rust files of a crate's library: in the folder of its `lib.rs`, and below. */
function rsFiles(dir: string, lib: string): string[] {
  const src = dirname(lib)
  if (!existsSync(src)) return []
  const out: string[] = []
  for (const f of readdirSync(src, { recursive: true }).map(String)) {
    if (!f.endsWith('.rs') || (src === dir && NOT_THE_LIBRARY.test(f))) continue
    if (statSync(join(src, f), { throwIfNoEntry: false })?.isFile()) out.push(join(src, f))
  }
  return out.sort()
}

/** `src/a/b.rs` → `a::b`; `src/lib.rs` → ``; `src/a/mod.rs` → `a`. */
function modulePath(lib: string, file: string): string {
  const rel = relative(dirname(lib), file).split('\\').join('/').replace(/\.rs$/, '')
  if (file === lib || rel === 'main') return ''
  return rel
    .replace(/\/mod$/, '')
    .split('/')
    .join('::')
}

/** `&Ctx` / `&fyrqo::Ctx`: the platform context an export may take first. */
const CTX_PARAM = /^&\s*(?:'\w+\s+)?(?:(?:::)?fyrqo\s*::\s*)?Ctx$/

/**
 * An endpoint's path: static segments, required `[name]` parameters, and route groups by their folder, `(app)`. The
 * macro checks the same (`is_route_path` in crates/fyrqo-macros, the same cases in its tests/fixtures).
 */
export const isRoutePath = (path: string): boolean =>
  path === '/' || /^(?:\/(?:[\w-][\w.-]*|\[[a-zA-Z_]\w*\]|\([^()/"\\]+\)))+$/.test(path)

/** The method, path and status of `#[fyrqo::api(GET, "/items/[id]", status = 200)]`, when it has the first two. */
function apiOf(args: string): RustExport['api'] {
  const [, method, status] =
    /^\s*([A-Z]+)\s*,\s*"(?:[^"\\]|\\.)*"\s*(?:,\s*status\s*=\s*(20[0-4])\s*)?,?\s*$/.exec(args) ??
    []
  const path = textOf(args)
  if (!method || !ENDPOINT_METHODS.some((verb) => verb === method)) return undefined
  if (!path || !isRoutePath(path)) return undefined
  return { method, path, ...(status && { status: Number(status) }) }
}

/** The attributes whose macro writes a function beside the one they stand on, named after it. */
const WRAPPED: ReadonlySet<string> = new Set(['export', 'api', 'before', 'after', 'plugin'])

/** Why two of these on one function can't be built: Rust would only say that a name is defined twice. */
function twice(marked: readonly Marked[], at: number): string | undefined {
  const one = marked[at]
  const other = marked
    .slice(0, at)
    .find((m) => m.item === one?.item && WRAPPED.has(m.mark) && WRAPPED.has(one.mark))
  if (!one || !other) return undefined
  return `This function has #[fyrqo::${other.mark}] already, on line ${other.line}, and takes one such attribute. Write another function for this one, which can call the first`
}

/**
 * Adds what one attribute stands on to its crate. Where the build can't read that, it stops: an endpoint, a hook or a
 * queue's consumer that is left out is missing from the app, and nothing else says so.
 */
function addMarked(
  crate: CrateInfo,
  { mark, args, item, macro }: Marked,
  code: string,
  file: string,
  path: (name: string) => string,
  error: (why: string) => Error,
): void {
  const struct = structAt(code, item)
  if (mark === 'durable_object') {
    if (struct) crate.worker.objects.push({ name: struct.name, path: path(struct.name) })
    return
  }
  const needs = `#[fyrqo::${mark}] needs ${RUST_MARKS[mark]}`
  if (macro)
    throw error(
      `#[fyrqo::${mark}] is in the macro \`${macro}\`. The build reads the source, where the functions a macro writes don't show: write each one out, with its attribute`,
    )
  if (mark === 'codec') {
    const type = textOf(args)
    if (!struct?.pub) throw error(needs)
    if (!type) throw error('#[fyrqo::codec("type")] needs the media type it reads and writes')
    crate.marks.push(`${mark} ${struct.name}`)
    crate.codecs.push({ type, path: path(struct.name) })
    return
  }
  const fn = functionAt(code, item)
  // The wrapper that the macro adds to an export is public, whatever the function is. The rest is called by its name.
  if (!fn || (mark !== 'export' && fn.visibility !== 'pub')) throw error(needs)
  const { name, async, ret } = fn
  crate.marks.push(`${mark} ${name}`)
  // One function, written once for each system or feature (`#[cfg(…)]`): cargo compiles one of them.
  if (crate.exports.some((e) => e.wrapper === path(EXPORT_WRAPPER_PREFIX + name))) return
  const own = { crate: crate.ident, name, wrapper: path(EXPORT_WRAPPER_PREFIX + name), async, file }
  if (mark === 'export' || mark === 'api') {
    const api = mark === 'api' ? apiOf(args) : undefined
    if (mark === 'api' && fn.generic) throw error(needs)
    if (mark === 'api' && !api)
      throw error(
        'expected #[fyrqo::api(GET, "/items/[id]")] with an HTTP method and absolute route path, and after them at most `status = 201` (200 to 204)',
      )
    // A leading `ctx: &Ctx` is filled in by the macro, not passed from TypeScript.
    const takes = CTX_PARAM.test(fn.params[0]?.rust ?? '')
    const params = takes ? fn.params.slice(1) : fn.params
    const request =
      api && wantsRequest(ret, takes)
        ? { wrapper: path(API_WRAPPER_PREFIX + name), takes }
        : undefined
    crate.exports.push({ ...own, params, ret, ...(api && { api }), ...(request && { request }) })
    return
  }
  if (async === (mark === 'plugin')) throw error(needs)
  // Hooks: their wrapper is called like an export's, with the request context (and the response) as JSON.
  if (mark === 'before' || mark === 'after')
    crate.exports.push({ ...own, params: [], ret: '()', hook: mark })
  else if (mark === 'scheduled') crate.worker.scheduled.push(path(name))
  else if (mark === 'queue')
    crate.worker.queues.push({ queue: textOf(args) ?? '', path: path(name) })
}

/** What serde changes about the JSON of a struct in a way that a contract can't say. */
const CUSTOM = [
  'transparent',
  'flatten',
  'with',
  'serialize_with',
  'deserialize_with',
  'skip_serializing',
  'skip_deserializing',
  'from',
  'into',
  'try_from',
  'tag',
]

/** The first of these attributes on a struct or on a field of it, as it is written. */
function customOf(attrs: string, body: string): string | undefined {
  for (const text of [attrs, ...splitTop(body).map((field) => leadingAttrs(field).attrs)]) {
    if (!isBuilt(text)) continue
    const own = serdeItems(text)
    const name = CUSTOM.find((item) => own.has(item))
    if (name) return `#[serde(${name})]`
    // One name to read and one to write.
    for (const item of ['rename', 'rename_all'])
      if (own.get(item)?.inner) return `#[serde(${item}(…))]`
  }
  return undefined
}

/** Structs with named fields: an approximate TS type (prefer `#[derive(fyrqo::Data)]`), and an endpoint's schema. */
function structsIn(code: string): RustStruct[] {
  const head = /\bpub\s+struct\s+([A-Za-z_]\w*)\s*\{/g
  return Array.from(code.matchAll(head)).flatMap(({ 0: all, 1: name = '', index }) => {
    const attrs = attributesBefore(code, index)
    if (!isBuilt(attrs)) return []
    const open = index + all.length - 1
    const body = code.slice(open + 1, matching(code, open))
    const named = dataFields(attrs, body)
    const fields = /\bData\b/.test(attrs) ? named : named.filter((f) => f.public)
    const custom =
      customOf(attrs, body) ??
      (readable(body) ? undefined : 'a field that the build cannot read') ??
      (fields.length === named.length
        ? undefined
        : 'a private field: make it public, or derive `fyrqo::Data`')
    const alias = splitTop(body).some((f) => serdeItems(leadingAttrs(f).attrs).has('alias'))
    return [
      {
        name,
        fields,
        ...(custom && { custom }),
        ...(alias && { customBody: '#[serde(alias)]' }),
        ...(serdeItems(attrs).has('deny_unknown_fields') && { strict: true }),
      },
    ]
  })
}

/**
 * The types with a `Serialize` or `Deserialize` of their own: nothing says what their JSON is. The trait stands right
 * before the `for`; as the bound of a type (`impl<T: Serialize> From<T> for …`) it is another trait's.
 */
const byHand = (code: string): string[] =>
  Array.from(
    code.matchAll(
      /\b(?:Serialize|Deserialize\s*<\s*'\w+\s*>)\s*for\s+(?:(?:::\s*)?\w+\s*::\s*)*(\w+)/g,
    ),
    ([, name = '']) => name,
  )

/** Reads one crate for a build: what Fyrqo's attributes stand on in its files, and its serde structs. */
function scan(from: AppCrate, target?: RustTarget): CrateInfo | undefined {
  const { name: pkg, ident, dir, lib, on } = from
  if (!pkg) return undefined
  const crate: CrateInfo = {
    package: pkg,
    ident,
    dir,
    backend: from.backend,
    ...(!from.own && { features: [...on].filter((feature) => from.features.has(feature)) }),
    exports: [],
    structs: [],
    data: [],
    worker: { scheduled: [], queues: [], objects: [] },
    codecs: [],
    marks: [],
  }
  const halves: RustHalfSource[] = []
  const joined = (...names: string[]): string => names.filter(Boolean).join('::')
  const files = (from.macros ? [] : rsFiles(dir, lib)).map((file) => {
    const source = readRust(readFileSync(file, 'utf8'), { features: on, target })
    return { file, source, module: modulePath(lib, file) }
  })
  const absent = files.flatMap((f) => f.source.absent.map((name) => joined(f.module, name)))
  const own = new Set(files.flatMap((f) => byHand(f.source.code)))
  for (const { file, source, module } of files) {
    if (absent.some((name) => `${module}::`.startsWith(`${name}::`))) continue
    const path = (name: string, inner: string): string => joined(ident, module, inner, name)
    for (const [i, m] of source.marked.entries()) {
      const error = (why: string): Error => new Error(`${file}:${m.line}: ${why}`)
      const again = twice(source.marked, i)
      if (again) throw error(again)
      addMarked(crate, m, source.code, file, (name) => path(name, m.module), error)
    }
    halves.push(readRustHalves(source, path))
    crate.data.push(...scanDataTypes(source.attributed))
    for (const struct of structsIn(source.attributed))
      crate.structs.push(
        own.has(struct.name)
          ? { ...struct, custom: 'a Serialize or Deserialize of its own' }
          : struct,
      )
  }
  return { ...crate, plugins: rustHalves(halves) }
}

/**
 * What the app's crates are compiled for. None is for both: a Rust Worker, whose pages the same app prerenders as a
 * native program.
 */
export function rustTarget(
  config: Pick<ResolvedConfig, 'adapter' | 'backend'>,
): RustTarget | undefined {
  if (config.adapter?.serverTarget !== 'browser') return 'host'
  return config.backend.runtime === 'rust' ? undefined : 'wasm'
}

/** One crate on its own, with its default features. */
export function scanCrate(dir: string): CrateInfo | undefined {
  const [crate] = appCrates(dir, '.')
  return crate && scan(crate)
}

/** The files the app's crates are made of: each one's manifest, lock file, build script and Rust sources. */
export const crateFiles = (root: string, crateDir: string): string[] =>
  appCrates(root, crateDir).flatMap(({ dir, lib }) => [
    ...['Cargo.toml', 'Cargo.lock', 'build.rs'].map((f) => join(dir, f)).filter(existsSync),
    ...rsFiles(dir, lib),
  ])

/**
 * The crates a build for `target` links: the app's own (`backend.crate`, the project's and their workspace members), and
 * of those they use by `path` the ones with something for the app. Without a target, what any build has.
 */
export function findCrates(root: string, crateDir: string, target?: RustTarget): CrateInfo[] {
  return appCrates(root, crateDir, target).flatMap((from) => {
    const crate = scan(from, target)
    if (!crate) return []
    return from.own || crate.marks.length + crate.worker.objects.length > 0 ? [crate] : []
  })
}

/**
 * A Rust type as TypeScript, as serde writes it to JSON (`dataRef`, the derive's mapping), for an export's
 * parameters and result: a `Result` is its `Ok` type (an `Err` is an HTTP error), `()` is `void`, and a type the
 * crates don't declare reads as `unknown`.
 */
export function rustToTs(rust: string, known: Set<string> = new Set()): string {
  const t = rust.trim()
  if (t === '()') return 'void'
  const result = /^(?:[\w:]+::)?Result\s*<(.*)>$/s.exec(t)
  if (result) return rustToTs(splitTop(result[1] ?? '')[0] ?? '', known)
  return dataRef(t, new Set(), (name) => (known.has(name) ? name : 'unknown'))
}

/** Include nested structs reachable through a signature, leaving unrelated definitions private. */
function signatureTypes(c: CrateInfo) {
  const seen = new Set<string>(c.data.flatMap((d) => d.refs))
  const structs = new Map(c.structs.map((s) => [s.name, s.fields]))
  const add = (rust: string) => {
    for (const name of rust.match(/[a-zA-Z_]\w*/g) ?? []) if (structs.has(name)) seen.add(name)
  }
  for (const f of c.exports) {
    add(f.ret)
    for (const p of f.params) add(p.rust)
  }
  for (const name of seen) for (const field of structs.get(name) ?? []) add(field.rust)
  return seen
}

/** Whether a module can declare something by this name. `delete` is a word of the language: it can only export it. */
export const declares = (name: string): boolean =>
  parseSync('name.ts', `const ${name} = 0`, { sourceType: 'module' }).errors.length === 0

/** `.fyrqo/types/rust.d.ts`: one `declare module 'rust:<crate>'` per crate. */
export function rustDts(crates: CrateInfo[]): string {
  let out = '// Generated by fyrqo from #[fyrqo::export] functions. Do not edit.\n'
  for (const c of crates) {
    const derived = new Set(c.data.map((d) => d.name))
    const known = new Set([...c.structs.map((s) => s.name), ...derived])
    out += `\ndeclare module 'rust:${c.ident}' {\n`
    // The validator allows explicit undefined on optional object fields. JSON
    // drops those keys on the wire, while the result follows serde exactly.
    if (c.exports.some((e) => e.api && e.params.some((p) => p.name === 'body')))
      out +=
        '  type $JsonInput<T> = T extends object ? { [K in keyof T]: $JsonInput<T[K]> | ({} extends Pick<T, K> ? undefined : never) } : T\n'
    // Exact types from `#[derive(fyrqo::Data)]`; names from other crates are opaque here.
    for (const d of c.data) out += `  export type ${d.name} = ${d.ts}\n`
    const missing = new Set(c.data.flatMap((d) => d.refs).filter((r) => !known.has(r)))
    for (const r of missing) out += `  type ${r} = unknown\n`
    const used = signatureTypes(c)
    for (const s of c.structs) {
      if (derived.has(s.name) || !used.has(s.name)) continue
      out += `  export interface ${s.name} {\n`
      for (const f of s.fields)
        out += `    ${/^[a-zA-Z_]\w*$/.test(f.name) ? f.name : JSON.stringify(f.name)}${f.optional ? '?' : ''}: ${rustToTs(f.rust, known)}\n`
      out += '  }\n'
    }
    for (const e of c.exports) {
      const word = !declares(e.name)
      const name = word ? `${e.name}_` : e.name
      if (word) out += `  export { ${name} as ${e.name} }\n`
      const own = word ? '' : 'export '
      if (e.hook) {
        out += `  /** Rust: \`${basename(e.file)}\` #[fyrqo::${e.hook}] fn ${e.name}: a hook for a \`${e.hook}\` list. */\n`
        out += `  ${own}const ${name}: import('fyrqo/server').${e.hook === 'before' ? 'Before' : 'After'}\n`
        continue
      }
      const params = e.params
        .map((p) => {
          const type = rustToTs(p.rust, known)
          return `${declares(p.name) ? p.name : `${p.name}_`}: ${e.api && p.name === 'body' ? `$JsonInput<${type}>` : type}`
        })
        .join(', ')
      out += `  /** Rust: \`${basename(e.file)}\` ${e.async ? 'async ' : ''}fn ${e.name}. */\n`
      out += `  ${own}function ${name}(${params}): Promise<${rustToTs(e.ret, known)}>\n`
      // The endpoint itself, for the module the build writes for it.
      if (e.request)
        out += `  export function ${e.name}${REQUEST}(ctx: import('fyrqo/server').RequestContext${params && `, ${params}`}): Promise<${rustToTs(e.ret, known)}>\n`
    }
    out += '}\n'
  }
  return out
}

/**
 * What the scan found in the crates in `dirs`, for Fyrqo's macros to compare with what they stand on: `crate <folder>`,
 * and below it a line `export slugify` for each (`crates/fyrqo-macros/src/found.rs`).
 */
export const foundList = (dirs: readonly string[], crates: readonly CrateInfo[]): string =>
  dirs
    .flatMap((dir) => [`crate ${dir}`, ...(crates.find((c) => c.dir === dir)?.marks ?? [])])
    .join('\n')

/** `match` arms calling every export's wrapper by `crate.name`. */
export function dispatchRs(crates: CrateInfo[]): string {
  const arms = [...wrappersOf(crates)]
    .map(([name, wrapper]) =>
      name.endsWith(REQUEST)
        ? `        "${name}" => fyrqo::endpoint::answer(args, ${wrapper}).await,`
        : `        "${name}" => ${wrapper}(args).await,`,
    )
    .join('\n')
  return `// Generated by fyrqo. Do not edit.
pub async fn dispatch(name: &str, args: Vec<fyrqo::serde_json::Value>) -> Result<fyrqo::serde_json::Value, String> {
    match name {
${arms}
        _ => Err(format!("no #[fyrqo::export] function {name}")),
    }
}
`
}

/**
 * The app's crates as dependencies of a generated one. One that they only use by `path` stays as they use it, with the
 * features they ask for.
 */
export const crateDeps = (crates: readonly CrateInfo[]): string =>
  crates
    .map(({ package: name, dir, features }) => {
      const only = features
        ? `, default-features = false, features = ${JSON.stringify(features)}`
        : ''
      return `${JSON.stringify(name)} = { path = ${JSON.stringify(dir)}${only} }\n`
    })
    .join('')

/**
 * With local fyrqo crates (a checkout, before or between releases), the app's own crates still ask crates.io for
 * `fyrqo`, and for `fyrqo-worker` in code for Cloudflare: patch both to the same checkout, so the whole build uses
 * one copy.
 */
export function patchSection(fyrqoDep: string, userCrates: number): string {
  if (!fyrqoDep.startsWith('{ path') || userCrates === 0) return ''
  const worker = fyrqoDep.replace(/"(?= }$)/, '-worker"')
  return `\n[patch.crates-io]\nfyrqo = ${fyrqoDep}\nfyrqo-worker = ${worker}\n`
}

/** The manifest of a generated library `name` that links the app's crates. `own`: what else it needs. */
const libraryToml = (
  name: string,
  crates: CrateInfo[],
  fyrqoDep: string,
  own: { dependencies: string; sections: string },
): string => `# Generated by fyrqo. Do not edit.
[package]
name = ${JSON.stringify(name)}
version = "0.0.0"
edition = "2024"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
fyrqo = ${fyrqoDep}
${own.dependencies}
${crateDeps(crates)}
${own.sections}
[workspace]
${patchSection(fyrqoDep, crates.length)}`

/** The Node-API addon crate `name` (dev and the TS runtime). `cli/rust-addon.ts` calls it. */
export function addonCrate(
  name: string,
  crates: CrateInfo[],
  fyrqoDep: string,
): Record<string, string> {
  return {
    'Cargo.toml': libraryToml(name, crates, fyrqoDep, {
      dependencies: ADDON_DEPENDENCIES,
      sections: '[build-dependencies]\nnapi-build = "2"\n',
    }),
    'build.rs': 'fn main() {\n    napi_build::setup();\n}\n',
    'src/lib.rs': ADDON_LIB,
    'src/dispatch.rs': dispatchRs(crates),
  }
}

/** The Wasm module `name` for edge targets. `cli/rust-wasm.ts` calls it, with texts it leaves in the module's memory. */
export function wasmCrate(
  name: string,
  crates: CrateInfo[],
  fyrqoDep: string,
): Record<string, string> {
  return {
    'Cargo.toml': libraryToml(name, crates, fyrqoDep, {
      dependencies: '',
      sections: '[profile.release]\nopt-level = "z"\nlto = true\n',
    }),
    'src/lib.rs': `// Generated by fyrqo. Do not edit.
mod dispatch;

/// Memory for the input.
#[unsafe(no_mangle)]
pub extern "C" fn fyrqo_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Frees a text the module gave.
///
/// # Safety
/// \`ptr\`/\`len\` must come from \`give\`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fyrqo_free(ptr: *mut u8, len: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, len, len) });
}

/// A text for JavaScript to read and free: \`(ptr << 32) | len\`.
fn give(text: String) -> u64 {
    let bytes = Box::leak(text.into_bytes().into_boxed_slice());
    ((bytes.as_mut_ptr() as u64) << 32) | bytes.len() as u64
}

/// Calls a function: \`{ name, args, now }\` in, \`{ ok }\` or \`{ err }\` out.
///
/// # Safety
/// \`ptr\`/\`len\` must come from \`fyrqo_alloc\` and hold the input.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fyrqo_call(ptr: *mut u8, len: usize) -> u64 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    give(fyrqo::wasm_call::call(&input, dispatch::dispatch))
}

/// What the last call panicked with.
#[unsafe(no_mangle)]
pub extern "C" fn fyrqo_panic() -> u64 {
    give(fyrqo::wasm_call::last_panic())
}
`,
    'src/dispatch.rs': dispatchRs(crates),
  }
}

/** How compiled bundles reach the Rust functions. */
export type RustLoader =
  | {
      kind: 'addon' /** Absolute path (dev), or `undefined` to look next to the bundle. */
      file?: string
    }
  | {
      kind: 'wasm' /** Module specifier the bundle imports (left external). */
      file: string
      /** The JavaScript the module needs (`wasmHost`). */
      glue?: string
    }
  | { kind: 'stub'; reason: string }

export const WASM_FILE = 'fyrqo-addon.wasm'

function loaderModule(loader: RustLoader): string {
  if (loader.kind === 'stub')
    return `export const call = () => Promise.reject(new Error(${scriptJson(loader.reason)}))\n`
  if (loader.kind === 'wasm') return wasmLoader(loader.file, loader.glue)
  return addonLoader(loader.file)
}

/**
 * How a crate's hooks are called from the TS runtime: the context goes as JSON (its request's head, path, params, `locals`,
 * `route.id`, locale and request id), and `{ locals }`, an answer, or the `after` hook's response come back. A response
 * with no body keeps the original's (an `after` hook gets the status and headers only). What the hook gave as an `Err`
 * is thrown here.
 */
const HOOK_BRIDGE = `import { error } from 'fyrqo/server'
const hookContext = (ctx) => ({
  method: ctx.request.method,
  url: ctx.request.url,
  path: ctx.path,
  headers: [...ctx.request.headers],
  params: ctx.params ?? {},
  locals: ctx.locals,
  route: ctx.route?.id ?? null,
  locale: ctx.locale,
  requestId: ctx.requestId,
})
const NULL_BODY = new Set([101, 103, 204, 205, 304])
const answer = ({ status, headers, body }, original) =>
  new Response(NULL_BODY.has(status) ? null : (body ?? original?.body ?? null), { status, headers })
const thrown = ({ response, status, message }) =>
  response ? answer(response) : status ? error(status, message) : new Error(message)
const fromBefore = (ctx, out) => {
  for (const [k, v] of out.headers ?? []) ctx.setHeader(k, v)
  if (out.thrown) throw thrown(out.thrown)
  if (out.response) return answer(out.response)
  return out.locals && typeof out.locals === 'object' ? { locals: out.locals } : undefined
}
const fromAfter = (response, out) => {
  if (out.thrown) throw thrown(out.thrown)
  return answer(out, response)
}
`

/** Resolves `rust:<crate>` imports in server bundles, beside `frameworkResolver`: the loader imports of Fyrqo too. */
export function rustImportPlugin(crates: CrateInfo[], loader: RustLoader): BunPlugin {
  return {
    name: 'fyrqo:rust',
    setup(build) {
      build.onResolve({ filter: /^rust:/ }, (args) => ({
        path: args.path,
        namespace: 'fyrqo-rust',
      }))
      build.onResolve({ filter: /^fyrqo-rust-loader$/ }, () => ({
        path: 'loader',
        namespace: 'fyrqo-rust',
      }))
      if (loader.kind === 'wasm')
        build.onResolve({ filter: new RegExp(`${WASM_FILE.replaceAll('.', '\\.')}$`) }, (args) => ({
          path: args.path,
          external: true,
        }))
      build.onLoad({ filter: /.*/, namespace: 'fyrqo-rust' }, (args) => {
        if (args.path === 'loader') return { contents: loaderModule(loader), loader: 'js' }
        const name = args.path.slice('rust:'.length)
        const crate = crates.find((c) => c.ident === name || c.package === name)
        if (!crate)
          throw new Error(
            `rust:${name}: no such crate. Crates: ${crates.map((c) => c.ident).join(', ') || 'none (add one with `fyrqo add crate:<name>` or set backend.crate)'}`,
          )
        const fns = crate.exports
          .map((e, i) => {
            // Generated code: the id as a string literal, escaped like any value written into code.
            const id = scriptJson(`${e.crate}.${e.name}`)
            const given = `rustArgs(${scriptJson(e.name)}, args, ${e.params.length})`
            const code =
              e.hook === 'before'
                ? `async (ctx) => fromBefore(ctx, await call(${id}, [hookContext(ctx)]))`
                : e.hook === 'after'
                  ? `async ({ ctx, response }) => fromAfter(response, await call(${id}, [hookContext(ctx), { status: response.status, headers: [...response.headers] }]))`
                  : `async (...args) => call(${id}, ${given})`
            // Its own name only in the list: a function may be called `delete`.
            const own = `const fn${i} = ${code}\nexport { fn${i} as ${e.name} }`
            if (!e.request) return own
            const asked = scriptJson(`${e.crate}.${e.name}${REQUEST}`)
            return `${own}\nexport const ${e.name}${REQUEST} = async (ctx, ...args) => callRustEndpoint(call, ${asked}, ${e.request.takes}, ctx, ${given})`
          })
          .join('\n')
        const hooks = crate.exports.some((e) => e.hook) ? HOOK_BRIDGE : ''
        const endpoints = crate.exports.some((e) => e.request)
          ? `import { callRustEndpoint } from '@fyrqo/server/rust-endpoint'\n`
          : ''
        const checks = crate.exports.some((e) => !e.hook)
          ? `import { rustArgs } from '@fyrqo/server/rust-args'\n`
          : ''
        return {
          contents: `import { call } from 'fyrqo-rust-loader'\n${checks}${endpoints}${hooks}${fns}\n`,
          loader: 'js',
        }
      })
    },
  }
}

/** Browser bundles can't call Rust functions (they run on the server). */
export function rustClientGuard(): BunPlugin {
  return {
    name: 'fyrqo:rust-client',
    setup(build) {
      build.onResolve({ filter: /^rust:/ }, (args) => {
        throw new Error(
          `${args.importer}: \`${args.path}\` runs on the server; islands can't import it. Call it in a loader and pass the result as props.`,
        )
      })
    },
  }
}

/**
 * Browser bundles can't import a file the host runs only on the server (an adapter's `serverOnly`; Cloudflare's
 * `src/worker.ts`, with its queue, cron and Durable Object code): it has the host's bindings and secrets.
 * `files` are absolute; `root` is what messages show them relative to.
 */
export function workerClientGuard(files: readonly string[], root: string): BunPlugin {
  const bare = (file: string): string => file.replace(/\.[cm]?[jt]sx?$/, '')
  const targets = new Map(files.map((f) => [bare(f), relative(root, f)]))
  // Only imports that end in one of the files' names reach the callback.
  const names = [...targets.keys()].map((f) => basename(f).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return {
    name: 'fyrqo:worker-client',
    setup(build) {
      if (names.length === 0) return
      build.onResolve({ filter: new RegExp(`(${names.join('|')})(\\.[cm]?[jt]sx?)?$`) }, (args) => {
        if (!args.path.startsWith('.') && !isAbsolute(args.path)) return undefined
        const shown = targets.get(bare(resolve(dirname(args.importer), args.path)))
        if (shown)
          throw new Error(
            `${args.importer}: ${shown} runs only on the server (in the Cloudflare Worker); islands can't import it. Use it from a loader or endpoint and pass the result as props.`,
          )
        return undefined
      })
    },
  }
}

/** The output file cargo writes for a cdylib named `name`. */
export function cdylibFile(targetDir: string, name: string, release: boolean): string {
  const lib = name.replace(/-/g, '_')
  const file =
    process.platform === 'win32'
      ? `${lib}.dll`
      : process.platform === 'darwin'
        ? `lib${lib}.dylib`
        : `lib${lib}.so`
  return join(targetDir, release ? 'release' : 'debug', file)
}
