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
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import { scriptJson } from '#config/text'
import { ENDPOINT_METHODS } from '#router/rules'
import { type DataType, dataFields, dataRef, scanDataTypes, splitTop } from './data-types.ts'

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
  /** `#[fyrqo::plugin]` functions (RFC 0031): the paths of the makers the generated app calls. */
  plugins?: string[]
  /** `#[fyrqo::codec("type")]` types: body codecs the Rust server registers (RFC 0031 §6). */
  codecs: { type: string; path: string }[]
}

const packageName = (toml: string): string | undefined =>
  /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/.exec(toml)?.[1]

/** Workspace members (`members = ["crates/*", "server"]`). */
function members(root: string, toml: string): string[] {
  const m = /\[workspace\][^[]*?\bmembers\s*=\s*\[([^\]]*)\]/.exec(toml)
  if (!m) return []
  const out: string[] = []
  for (const entry of (m[1] as string).match(/"([^"]+)"/g) ?? []) {
    const pattern = entry.slice(1, -1)
    if (pattern.endsWith('/*')) {
      const base = join(root, pattern.slice(0, -2))
      if (existsSync(base))
        for (const d of readdirSync(base))
          if (existsSync(join(base, d, 'Cargo.toml'))) out.push(join(base, d))
    } else out.push(join(root, pattern))
  }
  return out
}

function rsFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const f of readdirSync(dir, { recursive: true }).map(String))
    if (f.endsWith('.rs') && statSync(join(dir, f)).isFile()) out.push(join(dir, f))
  return out.sort()
}

/** `src/a/b.rs` → `a::b`; `src/lib.rs` → ``; `src/a/mod.rs` → `a`. */
function modulePath(srcDir: string, file: string): string {
  const rel = relative(srcDir, file).split('\\').join('/').replace(/\.rs$/, '')
  if (rel === 'lib' || rel === 'main') return ''
  return rel
    .replace(/\/mod$/, '')
    .split('/')
    .join('::')
}

/** `&Ctx` / `&fyrqo::Ctx`: the platform context an export may take first. */
const CTX_PARAM = /^&\s*(?:'\w+\s+)?(?:(?:::)?fyrqo\s*::\s*)?Ctx$/

// Only code can publish an endpoint. Exclude raw strings and comments while
// preserving quoted attribute arguments and ignoring comment markers in them.
function stripComments(src: string): string {
  return src.replace(
    /r(#+)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (token) =>
      token.startsWith('"') && !token.includes('#[') ? token : token.replace(/[^\n]/g, ' '),
  )
}

/**
 * An endpoint's path: static segments, required `[name]` parameters, and route groups by their folder, `(app)`. The
 * macro checks the same (`is_route_path` in crates/fyrqo-macros, the same cases in its tests/fixtures).
 */
export const isRoutePath = (path: string): boolean =>
  path === '/' || /^(?:\/(?:[\w-][\w.-]*|\[[a-zA-Z_]\w*\]|\([^()/"\\]+\)))+$/.test(path)

function parseApi(args: string, file: string) {
  const [, method, path] = /^\s*([A-Z]+)\s*,\s*"([^"\\]+)"\s*,?\s*$/.exec(args) ?? []
  if (!method || !ENDPOINT_METHODS.some((verb) => verb === method) || !path || !isRoutePath(path))
    throw new Error(
      `${file}: expected #[fyrqo::api(GET, "/items/[id]")] with an HTTP method and absolute route path`,
    )
  return { method, path }
}

/** Finds `#[fyrqo::export]` functions and serde structs in one crate. */
export function scanCrate(dir: string): CrateInfo | undefined {
  const toml = join(dir, 'Cargo.toml')
  if (!existsSync(toml)) return undefined
  const pkg = packageName(readFileSync(toml, 'utf8'))
  if (!pkg) return undefined
  const ident = pkg.replace(/-/g, '_')
  const src = join(dir, 'src')
  const exports: RustExport[] = []
  const structs: RustStruct[] = []
  const data: DataType[] = []
  const worker: WorkerEntries = { scheduled: [], queues: [], objects: [] }
  const plugins: string[] = []
  const codecs: CrateInfo['codecs'] = []
  for (const file of rsFiles(src)) {
    const code = stripComments(readFileSync(file, 'utf8'))
    const mod = modulePath(src, file)
    const path = (name: string): string => [ident, mod, name].filter(Boolean).join('::')
    const entry =
      /#\[\s*fyrqo\s*::\s*(scheduled|queue)\s*(?:\(\s*"([^"]*)"\s*\))?\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+async\s+fn\s+([A-Za-z_]\w*)/g
    for (let m = entry.exec(code); m; m = entry.exec(code)) {
      const fn = path(m[3] as string)
      if (m[1] === 'scheduled') worker.scheduled.push(fn)
      else worker.queues.push({ queue: m[2] ?? '', path: fn })
    }
    const object =
      /#\[\s*(?:worker\s*::\s*)?durable_object(?:\s*\([^)]*\))?\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+struct\s+([A-Za-z_]\w*)/g
    for (let m = object.exec(code); m; m = object.exec(code))
      worker.objects.push({ name: m[1] as string, path: path(m[1] as string) })
    const codec =
      /#\[\s*fyrqo\s*::\s*codec\s*\(\s*"([^"]+)"\s*\)\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+struct\s+([A-Za-z_]\w*)/g
    for (let m = codec.exec(code); m; m = codec.exec(code)) {
      const [, type = '', name = ''] = m
      codecs.push({ type, path: path(name) })
    }
    // Hooks: their wrapper is called like an export's, with the request context (and the response) as JSON.
    const hook =
      /#\[\s*fyrqo\s*::\s*(before|after)\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+async\s+fn\s+([A-Za-z_]\w*)/g
    for (let m = hook.exec(code); m; m = hook.exec(code)) {
      const name = m[2]
      if (!name) continue
      exports.push({
        crate: ident,
        name,
        wrapper: path(`${EXPORT_WRAPPER_PREFIX}${name}`),
        params: [],
        ret: '()',
        async: true,
        file,
        hook: m[1] === 'before' ? 'before' : 'after',
      })
    }
    // Plugins' Rust halves: the generated app adds each one the config lists, with its options. Their makers are
    // named as export wrappers are: a function is one or the other, so the names never meet.
    const plugin = /#\[\s*fyrqo\s*::\s*plugin\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+fn\s+([A-Za-z_]\w*)/g
    for (let m = plugin.exec(code); m; m = plugin.exec(code))
      if (m[1]) plugins.push(path(`${EXPORT_WRAPPER_PREFIX}${m[1]}`))
    // The path may name a route group, `"/(app)/stats"`, so only a `)` outside its quotes ends the arguments.
    const attr =
      /#\[\s*(?:(?:fyrqo\s*::\s*)?export|fyrqo\s*::\s*api\s*\(((?:"[^"]*"|[^")])*)\))\s*\]/g
    for (let m = attr.exec(code); m; m = attr.exec(code)) {
      const rest = code.slice(m.index + m[0].length)
      const sig =
        /^(?:\s*#\[[^\]]*\])*\s*pub\s+(async\s+)?fn\s+([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\(/.exec(rest)
      const api = m[1] === undefined ? undefined : parseApi(m[1], file)
      if (api && (!sig || sig[0].includes('<')))
        throw new Error(`${file}: #[fyrqo::api] needs a public, non-generic function`)
      if (!sig) continue
      let i = sig[0].length
      let depth = 1
      const start = i
      while (i < rest.length && depth > 0) {
        if (rest[i] === '(') depth++
        if (rest[i] === ')') depth--
        i++
      }
      const all = splitTop(rest.slice(start, i - 1)).map((p) => {
        const at = p.indexOf(':')
        return {
          name: p
            .slice(0, at)
            .replace(/\bmut\b/, '')
            .trim(),
          rust: p.slice(at + 1).trim(),
        }
      })
      // A leading `ctx: &Ctx` is filled in by the macro, not passed from TypeScript.
      const params = all[0] && CTX_PARAM.test(all[0].rust) ? all.slice(1) : all
      const tail = /^\s*(?:->\s*([^{]+?))?\s*(?:where\b[^{]*)?\{/.exec(rest.slice(i))
      const name = sig[2] as string
      exports.push({
        crate: ident,
        name,
        wrapper: [ident, mod, `${EXPORT_WRAPPER_PREFIX}${name}`].filter(Boolean).join('::'),
        params,
        ret: tail?.[1]?.trim() ?? '()',
        ...(api && { api }),
        async: !!sig[1],
        file,
      })
    }
    data.push(...scanDataTypes(code))
    // Other structs with named fields: an approximate TS type (prefer `#[derive(fyrqo::Data)]`).
    const st = /((?:#\[[^\]]*\]\s*)*)pub\s+struct\s+([A-Za-z_]\w*)\s*\{([^}]*)\}/g
    for (let m = st.exec(code); m; m = st.exec(code)) {
      const attrs = m[1] as string
      const named = dataFields(attrs, m[3] as string)
      const fields = /\bData\b/.test(attrs) ? named : named.filter((f) => f.public)
      const customSerde =
        fields.length !== named.length ||
        /#\[\s*serde\([^\]]*\b(?:transparent|flatten|with|serialize_with|deserialize_with|skip_serializing|skip_deserializing|from|into|try_from|tag|serialize|deserialize)\b/.test(
          m[0],
        )
      structs.push({ name: m[2] as string, fields, ...(customSerde && { customSerde }) })
    }
  }
  return { package: pkg, ident, dir, exports, structs, data, worker, plugins, codecs }
}

/** The folders of the app's crates: `backend.crate` and the project root when they have a manifest, and their workspace members. */
export function crateDirs(root: string, crateDir: string): string[] {
  const dirs = new Set<string>()
  for (const base of [join(root, crateDir), root]) {
    const toml = join(base, 'Cargo.toml')
    if (!existsSync(toml)) continue
    dirs.add(base)
    for (const d of members(base, readFileSync(toml, 'utf8'))) dirs.add(d)
  }
  return [...dirs]
}

/** The files the app's crates are made of: each one's manifest, lock file, build script and Rust sources. */
export const crateFiles = (root: string, crateDir: string): string[] =>
  crateDirs(root, crateDir).flatMap((dir) => [
    ...['Cargo.toml', 'Cargo.lock', 'build.rs'].map((f) => join(dir, f)).filter(existsSync),
    ...rsFiles(join(dir, 'src')),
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
      if (e.hook) {
        out += `  /** Rust: \`${basename(e.file)}\` #[fyrqo::${e.hook}] fn ${e.name}: a hook for a \`${e.hook}\` list. */\n`
        out += `  export const ${e.name}: import('fyrqo/server').${e.hook === 'before' ? 'Before' : 'After'}\n`
        continue
      }
      const params = e.params
        .map((p) => {
          const type = rustToTs(p.rust, known)
          return `${p.name}: ${e.api && p.name === 'body' ? `$JsonInput<${type}>` : type}`
        })
        .join(', ')
      out += `  /** Rust: \`${basename(e.file)}\` ${e.async ? 'async ' : ''}fn ${e.name}. */\n`
      out += `  export function ${e.name}(${params}): Promise<${rustToTs(e.ret, known)}>\n`
    }
    out += '}\n'
  }
  return out
}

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
 * With local fyrqo crates (a checkout, before or between releases), the app's own crates still
 * ask crates.io for `fyrqo`: patch it to the same checkout, so the whole build uses one copy.
 */
export function patchSection(fyrqoDep: string, userCrates: number): string {
  return fyrqoDep.startsWith('{ path') && userCrates > 0
    ? `\n[patch.crates-io]\nfyrqo = ${fyrqoDep}\n`
    : ''
}

/** The Node-API addon crate (dev and the TS runtime). */
export function addonCrate(crates: CrateInfo[], fyrqoDep: string): Record<string, string> {
  return {
    'Cargo.toml': `# Generated by fyrqo. Do not edit.
[package]
name = "fyrqo-addon"
version = "0.0.0"
edition = "2024"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
fyrqo = ${fyrqoDep}
napi = { version = "3", default-features = false, features = ["napi8", "async", "tokio_rt"] }
napi-derive = "3"
${crates.map((c) => depLine(c.package, c.dir)).join('\n')}

[build-dependencies]
napi-build = "2"

[workspace]
${patchSection(fyrqoDep, crates.length)}`,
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

/** The Wasm module for edge targets: `fyrqo_call(ptr, len)` takes and returns JSON. */
export function wasmCrate(crates: CrateInfo[], fyrqoDep: string): Record<string, string> {
  return {
    'Cargo.toml': `# Generated by fyrqo. Do not edit.
[package]
name = "fyrqo-wasm"
version = "0.0.0"
edition = "2024"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
fyrqo = ${fyrqoDep}
futures-executor = "0.3"
${crates.map((c) => depLine(c.package, c.dir)).join('\n')}

[profile.release]
opt-level = "z"
lto = true

[workspace]
${patchSection(fyrqoDep, crates.length)}`,
    'src/lib.rs': `// Generated by fyrqo. Do not edit.
mod dispatch;

/// Memory for the JSON input.
#[unsafe(no_mangle)]
pub extern "C" fn fyrqo_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// Frees an output returned by \`fyrqo_call\`.
///
/// # Safety
/// \`ptr\`/\`len\` must come from \`fyrqo_call\`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fyrqo_free(ptr: *mut u8, len: usize) {
    drop(unsafe { Vec::from_raw_parts(ptr, len, len) });
}

/// Calls \`{ name, args }\`; returns \`(ptr << 32) | len\` of \`{ ok }\` or \`{ err }\` JSON.
///
/// # Safety
/// \`ptr\`/\`len\` must come from \`fyrqo_alloc\` and hold the input.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fyrqo_call(ptr: *mut u8, len: usize) -> u64 {
    let input = unsafe { Vec::from_raw_parts(ptr, len, len) };
    let result = match fyrqo::serde_json::from_slice::<fyrqo::serde_json::Value>(&input) {
        Ok(v) => {
            let name = v["name"].as_str().unwrap_or_default().to_string();
            let args = v["args"].as_array().cloned().unwrap_or_default();
            futures_executor::block_on(dispatch::dispatch(&name, args))
        }
        Err(e) => Err(e.to_string()),
    };
    let out = match result {
        Ok(v) => fyrqo::serde_json::json!({ "ok": v }),
        Err(e) => fyrqo::serde_json::json!({ "err": e }),
    };
    let mut bytes = fyrqo::serde_json::to_vec(&out).unwrap_or_default().into_boxed_slice();
    let (p, l) = (bytes.as_mut_ptr(), bytes.len());
    std::mem::forget(bytes);
    ((p as u64) << 32) | l as u64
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
  | { kind: 'wasm' /** Module specifier the bundle imports (left external). */; file: string }
  | { kind: 'stub'; reason: string }

const ADDON_FILE = 'fyrqo-addon.node'
export const WASM_FILE = 'fyrqo-addon.wasm'

function loaderModule(loader: RustLoader): string {
  if (loader.kind === 'stub')
    return `export const call = () => Promise.reject(new Error(${scriptJson(loader.reason)}))\n`
  if (loader.kind === 'wasm')
    return `import mod from ${scriptJson(loader.file)}
let ready
/** Edge hosts import a .wasm file as a WebAssembly.Module; Bun gives its path. */
function instance() {
  ready ??= (async () => {
    let m = mod
    if (!(m instanceof WebAssembly.Module)) {
      const fs = ['node', 'fs/promises'].join(':')
      m = await WebAssembly.compile(await (await import(fs)).readFile(String(m)))
    }
    return (await WebAssembly.instantiate(m, {})).exports
  })()
  return ready
}
const enc = new TextEncoder()
const dec = new TextDecoder()
export async function call(name, args) {
  const x = await instance()
  const input = enc.encode(JSON.stringify({ name, args }))
  const ptr = x.fyrqo_alloc(input.length)
  new Uint8Array(x.memory.buffer, ptr, input.length).set(input)
  const packed = BigInt.asUintN(64, BigInt(x.fyrqo_call(ptr, input.length)))
  const at = Number(packed >> 32n)
  const len = Number(packed & 0xffffffffn)
  const out = JSON.parse(dec.decode(new Uint8Array(x.memory.buffer, at, len).slice()))
  x.fyrqo_free(at, len)
  if ('err' in out) throw new Error(out.err)
  return out.ok
}
`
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
          .map((e) => {
            // Generated code: the id as a string literal, escaped like any value written into code.
            const id = scriptJson(`${e.crate}.${e.name}`)
            if (e.hook === 'before')
              return `export const ${e.name} = async (ctx) => fromBefore(ctx, await call(${id}, [hookContext(ctx)]))`
            if (e.hook === 'after')
              return `export const ${e.name} = async ({ ctx, response }) => answer(await call(${id}, [hookContext(ctx), { status: response.status, headers: [...response.headers] }]), response)`
            return `export const ${e.name} = (...args) => call(${id}, args)`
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
