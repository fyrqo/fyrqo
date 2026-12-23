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
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import { record } from '#config/guards'
import { scriptJson } from '#config/text'
import { ENDPOINT_METHODS } from '#router/rules'
import {
  attributesBefore,
  type DataType,
  dataFields,
  dataRef,
  matching,
  scanDataTypes,
  splitTop,
} from './data-types.ts'
import { type RustHalf, type RustHalfSource, readRustHalves, rustHalves } from './rust-plugins.ts'
import { functionAt, type Marked, RUST_MARKS, readRust, structAt, textOf } from './rust-source.ts'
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
  api?: { method: string; path: string }
  /** `#[fyrqo::before]` / `#[fyrqo::after]`: a hook, named in a `before` or `after` list (RFC 0019 §6). */
  hook?: 'before' | 'after'
}

export interface RustStruct {
  name: string
  fields: { name: string; rust: string; optional: boolean }[]
  customSerde?: boolean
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

/** What a crate's `Cargo.toml` says of it. `undefined` without one. */
function manifest(dir: string) {
  const file = join(dir, 'Cargo.toml')
  if (!existsSync(file)) return undefined
  let toml: Record<string, unknown> | undefined
  try {
    toml = record(Bun.TOML.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : e}`)
  }
  const { name } = record(toml?.package) ?? {}
  const { path } = record(toml?.lib) ?? {}
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])
  // The features the app's builds compile it with: the default ones, and what those ask for.
  const features = new Set<string>()
  const ask = (feature: string): void => {
    if (features.has(feature)) return
    features.add(feature)
    list(record(toml?.features)?.[feature]).forEach(ask)
  }
  ask('default')
  return {
    name: typeof name === 'string' ? name : undefined,
    lib: join(dir, typeof path === 'string' ? path : 'src/lib.rs'),
    /** `["crates/*", "server"]`. */
    members: list(record(toml?.workspace)?.members),
    features,
  }
}

/** The folders of a workspace's members. */
function memberDirs(root: string, members: readonly string[]): string[] {
  const matching = (member: string): string[] => {
    const manifests = new Bun.Glob(`${member}/Cargo.toml`)
    return [...manifests.scanSync({ cwd: root, followSymlinks: true })].map(dirname).sort()
  }
  const dirs = members.flatMap((m) => (/[*?[]/.test(m) ? matching(m) : [m]))
  return dirs.map((d) => join(root, d))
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

/** The method and path of `#[fyrqo::api(GET, "/items/[id]")]`, when it has them. */
function apiOf(args: string): RustExport['api'] {
  const [, method] = /^\s*([A-Z]+)\s*,\s*"(?:[^"\\]|\\.)*"\s*,?\s*$/.exec(args) ?? []
  const path = textOf(args)
  if (!method || !ENDPOINT_METHODS.some((verb) => verb === method)) return undefined
  return path && isRoutePath(path) ? { method, path } : undefined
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
  const own = { crate: crate.ident, name, wrapper: path(EXPORT_WRAPPER_PREFIX + name), async, file }
  if (mark === 'export' || mark === 'api') {
    const api = mark === 'api' ? apiOf(args) : undefined
    if (mark === 'api' && fn.generic) throw error(needs)
    if (mark === 'api' && !api)
      throw error(
        'expected #[fyrqo::api(GET, "/items/[id]")] with an HTTP method and absolute route path',
      )
    // A leading `ctx: &Ctx` is filled in by the macro, not passed from TypeScript.
    const params = CTX_PARAM.test(fn.params[0]?.rust ?? '') ? fn.params.slice(1) : fn.params
    crate.exports.push({ ...own, params, ret, ...(api && { api }) })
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

/** Structs with named fields: an approximate TS type (prefer `#[derive(fyrqo::Data)]`), and an endpoint's schema. */
function structsIn(code: string): RustStruct[] {
  const head = /\bpub\s+struct\s+([A-Za-z_]\w*)\s*\{/g
  return Array.from(code.matchAll(head), ({ 0: all, 1: name = '', index }) => {
    const attrs = attributesBefore(code, index)
    const open = index + all.length - 1
    const body = code.slice(open + 1, matching(code, open))
    const named = dataFields(attrs, body)
    const fields = /\bData\b/.test(attrs) ? named : named.filter((f) => f.public)
    const customSerde =
      fields.length !== named.length ||
      /#\[\s*serde\([^\]]*\b(?:transparent|flatten|with|serialize_with|deserialize_with|skip_serializing|skip_deserializing|from|into|try_from|tag|serialize|deserialize)\b/.test(
        attrs + body,
      )
    return { name, fields, ...(customSerde && { customSerde }) }
  })
}

/** Reads one crate: what Fyrqo's attributes stand on in its files, and its serde structs. */
export function scanCrate(dir: string): CrateInfo | undefined {
  const { name: pkg, lib, features } = manifest(dir) ?? {}
  if (!pkg || !lib) return undefined
  const ident = pkg.replace(/-/g, '_')
  const crate: CrateInfo = {
    package: pkg,
    ident,
    dir,
    exports: [],
    structs: [],
    data: [],
    worker: { scheduled: [], queues: [], objects: [] },
    codecs: [],
    marks: [],
  }
  const halves: RustHalfSource[] = []
  const joined = (...names: string[]): string => names.filter(Boolean).join('::')
  const files = rsFiles(dir, lib).map((file) => {
    const source = readRust(readFileSync(file, 'utf8'), features)
    return { file, source, module: modulePath(lib, file) }
  })
  const absent = files.flatMap((f) => f.source.absent.map((name) => joined(f.module, name)))
  for (const { file, source, module } of files) {
    if (absent.some((name) => `${module}::`.startsWith(`${name}::`))) continue
    const path = (name: string, inner: string): string => joined(ident, module, inner, name)
    for (const m of source.marked)
      addMarked(
        crate,
        m,
        source.code,
        file,
        (name) => path(name, m.module),
        (why) => new Error(`${file}:${m.line}: ${why}`),
      )
    halves.push(readRustHalves(source, path))
    crate.data.push(...scanDataTypes(source.attributed))
    crate.structs.push(...structsIn(source.attributed))
  }
  return { ...crate, plugins: rustHalves(halves) }
}

/** The folders of the app's crates: `backend.crate` and the project root when they have a manifest, and their workspace members. */
export function crateDirs(root: string, crateDir: string): string[] {
  const dirs = new Set<string>()
  for (const base of [join(root, crateDir), root]) {
    const { members } = manifest(base) ?? {}
    if (members) for (const d of [base, ...memberDirs(base, members)]) dirs.add(d)
  }
  return [...dirs]
}

/** The files the app's crates are made of: each one's manifest, lock file, build script and Rust sources. */
export const crateFiles = (root: string, crateDir: string): string[] =>
  crateDirs(root, crateDir).flatMap((dir) => [
    ...['Cargo.toml', 'Cargo.lock', 'build.rs'].map((f) => join(dir, f)).filter(existsSync),
    ...rsFiles(dir, manifest(dir)?.lib ?? join(dir, 'src', 'lib.rs')),
  ])

/** The app's crates: `backend.crate` (a crate or a workspace) and the root workspace members. */
export function findCrates(root: string, crateDir: string): CrateInfo[] {
  const out: CrateInfo[] = []
  for (const d of crateDirs(root, crateDir)) {
    const c = scanCrate(d)
    if (c) out.push(c)
  }
  return out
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
const declares = (name: string): boolean =>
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
    }
    out += '}\n'
  }
  return out
}

/**
 * What the scan found, for Fyrqo's macros to compare with what they stand on: `crate <folder>`, and below it a line
 * `export slugify` for each (`crates/fyrqo-macros/src/found.rs`).
 */
export const foundList = (crates: readonly CrateInfo[]): string =>
  crates.flatMap((c) => [`crate ${c.dir}`, ...c.marks]).join('\n')

/** `match` arms calling every export's wrapper by `crate.name`. */
export function dispatchRs(crates: CrateInfo[]): string {
  const arms = crates
    .flatMap((c) => c.exports)
    .map((e) => `        "${e.crate}.${e.name}" => ${e.wrapper}(args).await,`)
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

const depLine = (name: string, dir: string): string =>
  `${JSON.stringify(name)} = { path = ${JSON.stringify(dir)} }`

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
${crates.map((c) => depLine(c.package, c.dir)).join('\n')}

${own.sections}
[workspace]
${patchSection(fyrqoDep, crates.length)}`

/** The Node-API addon crate `name` (dev and the TS runtime). */
export function addonCrate(
  name: string,
  crates: CrateInfo[],
  fyrqoDep: string,
): Record<string, string> {
  return {
    'Cargo.toml': libraryToml(name, crates, fyrqoDep, {
      dependencies: `napi = { version = "3", default-features = false, features = ["napi8", "async", "tokio_rt"] }
napi-derive = "3"`,
      sections: '[build-dependencies]\nnapi-build = "2"\n',
    }),
    'build.rs': 'fn main() {\n    napi_build::setup();\n}\n',
    'src/lib.rs': `// Generated by fyrqo. Do not edit.
mod dispatch;

#[napi_derive::napi]
pub async fn call(name: String, args: String) -> napi::Result<String> {
    let args: Vec<fyrqo::serde_json::Value> =
        fyrqo::serde_json::from_str(&args).map_err(|e| napi::Error::from_reason(e.to_string()))?;
    let out = dispatch::dispatch(&name, args).await.map_err(napi::Error::from_reason)?;
    Ok(out.to_string())
}
`,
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

const ADDON_FILE = 'fyrqo-addon.node'
export const WASM_FILE = 'fyrqo-addon.wasm'

function loaderModule(loader: RustLoader): string {
  if (loader.kind === 'stub')
    return `export const call = () => Promise.reject(new Error(${scriptJson(loader.reason)}))\n`
  if (loader.kind === 'wasm') return wasmLoader(loader.file, loader.glue)
  return `import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
let addon
function load() {
  const require = createRequire(import.meta.url)
  const tries = [
    globalThis.process?.env?.FYRQO_ADDON,
    ${loader.file ? scriptJson(loader.file) : 'undefined'},
    fileURLToPath(new URL('./${ADDON_FILE}', import.meta.url)),
    fileURLToPath(new URL('./server/${ADDON_FILE}', import.meta.url)),
  ].filter(Boolean)
  for (const f of tries) {
    try {
      return require(f)
    } catch {}
  }
  throw new Error('[fyrqo] the Rust addon (${ADDON_FILE}) was not found next to the server bundle; set FYRQO_ADDON to its path')
}
export async function call(name, args) {
  addon ??= load()
  return JSON.parse(await addon.call(name, JSON.stringify(args)))
}
`
}

/**
 * How a crate's hooks are called from the TS runtime: the context goes as JSON (its request's head, params, `locals`,
 * `route.id`, locale and request id), and `{ locals }`, an answer, or the `after` hook's response come back. A
 * response with no body keeps the original's (an `after` hook gets the status and headers only).
 */
const HOOK_BRIDGE = `const hookContext = (ctx) => ({
  method: ctx.request.method,
  url: ctx.request.url,
  headers: [...ctx.request.headers],
  params: ctx.params ?? {},
  locals: ctx.locals,
  route: ctx.route?.id ?? null,
  locale: ctx.locale,
  requestId: ctx.requestId,
})
const NULL_BODY = new Set([101, 103, 204, 205, 304])
const answer = (r, original) =>
  new Response(r.body ?? (original && !NULL_BODY.has(r.status) ? original.body : null), {
    status: r.status,
    headers: r.headers,
  })
const fromBefore = (ctx, out) => {
  for (const [k, v] of out.headers ?? []) ctx.setHeader(k, v)
  if (out.response) return answer(out.response)
  return out.locals && typeof out.locals === 'object' ? { locals: out.locals } : undefined
}
`

/** Resolves `rust:<crate>` imports in server bundles. */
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
            const code =
              e.hook === 'before'
                ? `async (ctx) => fromBefore(ctx, await call(${id}, [hookContext(ctx)]))`
                : e.hook === 'after'
                  ? `async ({ ctx, response }) => answer(await call(${id}, [hookContext(ctx), { status: response.status, headers: [...response.headers] }]), response)`
                  : `(...args) => call(${id}, args)`
            // Its own name only in the list: a function may be called `delete`.
            return `const fn${i} = ${code}\nexport { fn${i} as ${e.name} }`
          })
          .join('\n')
        const hooks = crate.exports.some((e) => e.hook) ? HOOK_BRIDGE : ''
        return {
          contents: `import { call } from 'fyrqo-rust-loader'\n${hooks}${fns}\n`,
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

export { ADDON_FILE }
