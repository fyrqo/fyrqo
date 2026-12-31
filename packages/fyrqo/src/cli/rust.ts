/**
 * `--runtime rust`: compiles the app's TS into a Rust crate, builds it with cargo, and
 * prerenders static pages with the resulting binary. No JS engine is involved at run time.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { hostBundle } from '#adapters/utils/host'
import type { RenderReport } from '#adapters/utils/report'
import { inlineEnvSource, localize, slashedLinks } from '#compiler'
import {
  BESIDE_FILE,
  compileRustApp,
  PortableError,
  type RustApp,
  type RustAppOptions,
} from '#compiler/rust'
import { ENV_WORK_DIR } from '#config/defaults'
import { CLOUDFLARE_WORKER_MAX_GZIP, ENV_RUST_FOUND } from '#config/defaults-hosts'
import { record } from '#config/guards'
import { crateDirs } from './app-crates.ts'
import { besideNotes, buildBeside, orAlone, staysBeside } from './beside.ts'
import { cloudflareBindings } from './bindings.ts'
import { builtinFeatures, builtinUse } from './builtins.ts'
import type { ResolvedConfig } from './config.ts'
import { type BuiltinFeatures, fyrqoDep, withFeatures } from './crate-version.ts'
import {
  addonCrate,
  type CrateInfo,
  cdylibFile,
  crateDeps,
  findCrates,
  foundList,
  patchSection,
  rustDts,
  rustTarget,
  wasmCrate,
} from './crates.ts'
import { browserElements } from './element-imports.ts'
import { type BuildEnv, publicEnv } from './env.ts'
import { extract, localizeOptions } from './i18n/index.ts'
import { describeImage } from './images/index.ts'
import { type ChosenProgram, chosen, programOf } from './languages/build.ts'
import { foreignSystem, isStatic, placeOf } from './languages/hosts.ts'
import { rust, TRIPLES } from './languages/rust.ts'
import { isWindows, type System, thisSystem } from './languages/systems.ts'
import { rustPlugins } from './plugins.ts'
import { leaveOut, prerenderPages } from './prerender.ts'
import { reactiveModules } from './reactive-modules.ts'
import { rustApiFiles } from './rust-api.ts'
import { cleanCache, markUsed, unitsOf, whileBuilding } from './rust-cache.ts'
import { RustHalfError } from './rust-plugins.ts'
import { type RustTarget, WASM_TARGET } from './rust-source.ts'
import { bindgen, cargoBin, run } from './rust-tools.ts'
import { wasmHost } from './rust-wasm.ts'
import {
  RUST_USER_WORKER,
  type RustWorkerExports,
  rustWorkerEntries,
  type WorkerJobs,
  workerCrate,
  workerShim,
} from './rust-worker.ts'
import { validatorCode } from './validator-code.ts'

export { CRATE_VERSION, fyrqoDep } from './crate-version.ts'
export { cargoBin, lockedVersion } from './rust-tools.ts'

export interface RustBuild {
  /** The server binary in `dist/server`. */
  binary: string
  /** Pages the binary prerendered into the client dir. */
  prerendered: string[]
  /** The generated crate's `Cargo.toml` the binary was built from. */
  manifest: string
  /** The files of the JavaScript that Bun runs beside it, when the app has some. */
  beside?: string[]
}

/** A local checkout of the fyrqo crates: the option, or the repo this CLI runs from. */
export function localCrates(option?: string): string | undefined {
  if (option) return resolve(option)
  let dir = import.meta.dir
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'crates', 'fyrqo', 'Cargo.toml'))) return join(dir, 'crates')
    dir = dirname(dir)
  }
  return undefined
}

/** What the Rust translator writes for a `fetch` call (`compiler/rust/fetch.ts`): `fetch(…)`, `fetch_for(…)`. */
const FETCH_CALL = 'fyrqo::fetch::fetch'
/** And for a regular expression (`compiler/rust/matching.ts`). */
const PATTERN = 'fyrqo::js::Pattern'

/** The native and Worker manifests depend on the same emitted module, even when a page was filtered out. */
function runtimeFeatures(config: ResolvedConfig, code: string): BuiltinFeatures {
  const { fyrqo, server } = builtinFeatures(builtinUse(config))
  const draws = code.includes('fyrqo::PageModule::new(') || code.includes('fyrqo::Render')
  const matches = code.includes(PATTERN)
  return {
    fyrqo: [...fyrqo, ...(draws ? ['renderer'] : []), ...(matches ? ['patterns'] : [])],
    server,
  }
}

/**
 * `fyrqo-server`'s cargo features for this app, each only when the app asks for it: `memory-profile` (dhat as the
 * allocator) for heap profiles (`server.profile: { heap: true }`), `cpu-profile` (pprof's sampling profiler) for CPU
 * profiles (`server.profile: { cpu: true }`), `tls` (rustls, QUIC: a larger binary and a longer build) for
 * `server.tls`, `fetch` (the HTTP client) for an app whose compiled code calls `fetch`, and `beside` for one with code
 * that stays JavaScript.
 */
export function serverFeatures(server: { profile?: unknown; tls?: unknown }, code = ''): string[] {
  const p = server.profile
  const heap = typeof p === 'object' && p !== null && Reflect.get(p, 'heap') === true
  const cpu = typeof p === 'object' && p !== null && Reflect.get(p, 'cpu') === true
  // `tls: true` (a self-signed certificate) needs it as much as an object does.
  const tls = server.tls === true || (typeof server.tls === 'object' && server.tls !== null)
  const calls = code.includes(FETCH_CALL)
  return [
    ...(heap ? ['memory-profile'] : []),
    ...(cpu ? ['cpu-profile'] : []),
    ...(tls ? ['tls'] : []),
    ...(calls ? ['fetch'] : []),
    ...(code.includes(`.beside("${BESIDE_FILE}")`) ||
    code.includes('.program(fyrqo::program::Program {')
      ? ['beside']
      : []),
  ]
}

/**
 * The generated crate's manifest (with the app's own crates for `rust:` imports). `builtins`: the built-in plugins'
 * features; with them, both crates are without their defaults, so a plugin the app doesn't use is compiled out.
 */
export function cargoToml(
  binary: string,
  crates: string | undefined,
  user: CrateInfo[] = [],
  features: readonly string[] = [],
  builtins?: BuiltinFeatures,
): string {
  const dep = (name: string): string => fyrqoDep(name, crates)
  return `# Generated by fyrqo. Do not edit.
[package]
name = "fyrqo-app-${binary}"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = ${JSON.stringify(binary)}
path = "src/main.rs"

[dependencies]
fyrqo = ${builtins ? withFeatures(dep('fyrqo'), builtins.fyrqo, false) : dep('fyrqo')}
fyrqo-server = ${builtins ? withFeatures(dep('fyrqo-server'), ['sqlite', ...builtins.server, ...features], false) : withFeatures(dep('fyrqo-server'), features)}
${crateDeps(user)}
# One optimization over the whole program: faster and smaller, for a longer build.
[profile.release]
lto = true
codegen-units = 1

[workspace]
${patchSection(dep('fyrqo'), user.length)}`
}

const MAIN_RS = `// Generated by fyrqo. Do not edit.
mod app;

fn main() -> std::process::ExitCode {
    fyrqo_server::exit_code(fyrqo_server::start(app::app(), app::PRERENDER))
}
`

/**
 * What every cargo build of the app gets: where to build, and for Fyrqo's macros where the generated Rust is and what
 * the scan found. `dir` has the crate that is built: another build at the same time can have found other functions.
 */
export const cargoEnv = (config: ResolvedConfig, dir: string): Record<string, string> => ({
  CARGO_TARGET_DIR: config.rust.targetDir,
  [ENV_WORK_DIR]: config.workDir,
  [ENV_RUST_FOUND]: join(dir, FOUND_FILE),
})
const FOUND_FILE = 'found.txt'

/** A target as cargo's environment variables name it. */
const envName = (triple: string): string => triple.replaceAll('-', '_').toUpperCase()

/** Compiles the crate in `dir`, which links the app's. Every build of the app goes through here. */
async function cargoBuild(
  config: ResolvedConfig,
  crates: readonly CrateInfo[],
  dir: string,
  options: {
    release: boolean
    target: RustTarget
    label?: string
    env?: Record<string, string>
    log?: ((message: string) => void) | undefined
  },
): Promise<void> {
  const { release, target, label } = options
  const manifest = join(dir, 'Cargo.toml')
  const { targetDir, cacheBytes, jobs } = config.rust
  const args = ['build', '--manifest-path', manifest, '-j', String(jobs)]
  // What it says of its work for programs; errors are printed as ever.
  args.push('--message-format=json-render-diagnostics')
  if (release) args.push('--release')
  if (target === 'wasm') args.push('--target', WASM_TARGET)
  else if (target !== 'host') args.push('--target', TRIPLES[target])
  const dirs = crateDirs(config.root, config.backend.crate, target)
  writeFiles(dir, { [FOUND_FILE]: foundList(dirs, crates) })
  const what = `cargo build${label ? ` (${label})` : ''}`
  try {
    const env = { ...cargoEnv(config, dir), ...options.env }
    const said = await whileBuilding(targetDir, () => run([cargoBin(), ...args], env, what))
    const triple = target === 'wasm' ? WASM_TARGET : target === 'host' ? '' : TRIPLES[target]
    const profile = join(targetDir, triple, release ? 'release' : 'debug')
    markUsed(unitsOf(said), profile, packageOf(readFileSync(manifest, 'utf8')))
  } catch (error) {
    if (target === 'host' || target === 'wasm' || !(error instanceof Error)) throw error
    throw new Error(
      `${error.message}\nFor ${target} it needs a linker and a C compiler for ${TRIPLES[target]} on this machine. Without them, build on ${target}, for example while the container image is made.`,
    )
  }
  const freed = await cleanCache(targetDir, cacheBytes)
  if (freed)
    options.log?.(
      `rust: removed ${(freed / 1e9).toFixed(1)} GB of old build results from ${targetDir} (rust.cacheBytes)`,
    )
}

/** The name of the crate that a manifest of ours describes. */
const packageOf = (manifest: string): string => /^name = "(.*)"/m.exec(manifest)?.[1] ?? ''

/** Where cargo writes: a build for another system has a folder of its own. */
const cargoOut = (targetDir: string, system: System | undefined): string =>
  system ? join(targetDir, TRIPLES[system]) : targetDir

/** The kinds of all that `platform.env` has besides variables: those of a Worker, and the objects of `bindings`. */
function kindsOfBindings(config: ResolvedConfig): Record<string, string> | undefined {
  const own = Object.keys(config.bindings).map((name) => [name, 'package'] as const)
  const others = cloudflareBindings(config.workDir)
  return own.length ? { ...others, ...Object.fromEntries(own) } : others
}

/**
 * What the TS build does to a module's source before it compiles it, done to the Rust app's too, so both
 * runtimes render the same HTML:
 * - public environment variables are inlined (their values at build time);
 * - `import.meta.env.DEV` and `process.env.NODE_ENV` are inlined for the stage (`dev`), as the bundler defines
 *   them in the TS bundle;
 * - with `i18n`, messages are compiled to lookups (the same extraction, so the same ids), which the Rust
 *   translator turns into `fyrqo::i18n` calls.
 */
/** Where the app keeps its routes, middleware, channels and jobs, for the Rust compiler. */
const conventions = (
  config: ResolvedConfig,
): {
  routesDir: string
  hooksFile: string
  channelsDir: string
  jobsDir: string
  apiBase: string | undefined
  routes: ResolvedConfig['backend']['routes']
  rules: ResolvedConfig['app']['rules']
} => ({
  routesDir: config.routesDir,
  rules: config.app.rules,
  apiBase: config.api.base,
  routes: config.backend.routes,
  jobsDir: config.jobsDir,
  hooksFile: `${config.hooksFile}.ts`,
  channelsDir: config.channelsDir,
})

function sourceTransform(
  config: ResolvedConfig,
  buildEnv: BuildEnv,
  dev: boolean,
): {
  dev: boolean
  transform: (file: string, source: string) => string
} {
  const env = { ...publicEnv(config.env, buildEnv), dev, form: config.service?.form?.name }
  const i18n = config.i18n
  const options = i18n ? localizeOptions(config, i18n, extract(config, i18n)) : undefined
  const browserOnly = browserElements(config.root)
  return {
    dev,
    transform: (file, source) => {
      const linked = slashedLinks(file, browserOnly.source(file, source), config.app.trailingSlash)
      const code = inlineEnvSource(file, linked, env).code
      const o = options?.(file)
      return o ? localize(code, file, { ...o, native: true }).code : code
    },
  }
}

/**
 * The name of the generated crate in `dir`, and of what cargo makes of it. Cargo gives its lock on the target folder
 * back before the CLI copies that file, and projects and services share the folder. A name by the crate's own folder
 * keeps every other build from writing the same file.
 */
const crateName = (base: string, dir: string): string => `${base}-${Bun.hash(dir).toString(36)}`
const cargoBinary = (config: ResolvedConfig): string =>
  crateName(config.rust.binary, config.rust.genDir)

/** The Wasm module cargo made of the crate `name`. */
const wasmFile = (config: ResolvedConfig, name: string): string =>
  join(config.rust.targetDir, WASM_TARGET, 'release', `${name.replaceAll('-', '_')}.wasm`)

/** Names what a Rust server does otherwise than a TypeScript one, and what has no type, though the app builds. */
function logNotes(root: string, app: RustApp, log: (message: string) => void): void {
  for (const line of besideNotes(root, app.staying)) log(`rust: ${line}`)
  for (const i of app.clientOnlyIslands) log(`rust: island rendered in the browser only: ${i}`)
  for (const w of [...app.tsOnly, ...app.untyped]) log(`rust: warning: ${w}`)
}

/**
 * Writes the crate to `rust.genDir`; returns its directory. `features`: more of `fyrqo-server`'s, past the ones the
 * config asks for (`test`, for `fyrqo/test`).
 */
export async function writeRustCrate(
  config: ResolvedConfig,
  log: (message: string) => void,
  env: BuildEnv = process.env,
  features: readonly string[] = [],
  crates: CrateInfo[] = findCrates(config.root, config.backend.crate, rustTarget(config)),
): Promise<string> {
  return (await writeCrate(config, log, env, features, crates, await programOf(config))).dir
}

async function writeCrate(
  config: ResolvedConfig,
  log: (message: string) => void,
  env: BuildEnv,
  features: readonly string[],
  crates: CrateInfo[],
  program?: ChosenProgram | undefined,
  dev = false,
): Promise<{ dir: string; app: RustApp }> {
  const bindings = kindsOfBindings(config)
  // The plugins' Rust halves; one without a half is a warning that names it (RFC 0031 §1).
  const plugins = rustPlugins(config.plugins, crates, (m) => log(`rust: ${m}`))
  const operations = join(config.outDir, 'server', 'operations.json')
  const validators = existsSync(operations)
    ? validatorCode(record(JSON.parse(readFileSync(operations, 'utf8'))) ?? {}, 'rust')
    : ''
  const options: RustAppOptions = {
    beside: staysBeside(config),
    besideProcesses: config.backend.processes,
    program: program?.options,
    endpoints: rustApiFiles(config, crates),
    validators,
    idempotencyTtl: config.idempotency?.ttl,
    drivers: config.rustDrivers,
    root: config.root,
    srcDir: config.srcDir,
    ...conventions(config),
    reactive: reactiveModules(),
    crates,
    plugins,
    ...(bindings ? { bindings } : {}),
    ...sourceTransform(config, env, dev),
    // The same `ImageSource` the TS build gave each import (a pure function of file and config).
    image: (file) => describeImage(file, readFileSync(file), config.images).source,
  }
  const app = await orAlone(config, () => compileRustApp(options))
  logNotes(config.root, app, log)
  for (const line of program?.lines(app.inside) ?? []) log(line)
  const dir = config.rust.genDir
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(
    join(dir, 'Cargo.toml'),
    cargoToml(
      cargoBinary(config),
      localCrates(config.rust.fyrqo),
      // The code may be a Worker's too. This crate is the native server.
      findCrates(config.root, config.backend.crate, foreignSystem(config) ?? 'host'),
      [...serverFeatures(config.server, app.code), ...features],
      runtimeFeatures(config, app.code),
    ),
  )
  writeFileSync(join(dir, 'src', 'main.rs'), MAIN_RS)
  writeFileSync(join(dir, 'src', 'app.rs'), app.code)
  return { dir, app }
}

/** The server of a Rust build before any page is made: its file, its crate and what runs in Bun beside it. */
export interface RustServerBuild extends Omit<RustBuild, 'prerendered'> {
  /** What of the app stays JavaScript, one line for each. */
  stays: string[]
}

/**
 * Builds the crate and copies the binary to the `server` folder of the build. `features`: see `buildRust`. `dev`: for
 * the dev server, whose `import.meta.env` it has.
 */
export async function buildRustServer(
  config: ResolvedConfig,
  log: (message: string) => void,
  features: readonly string[] = [],
  dev = false,
): Promise<RustServerBuild> {
  // Says what is missing here for another system, before anything is compiled.
  chosen(rust, placeOf(config))
  const system = foreignSystem(config)
  const crates = findCrates(config.root, config.backend.crate, rustTarget(config))
  if (system) {
    const [entry, client] = [
      join(config.outDir, 'server', 'entry.js'),
      join(config.outDir, 'client'),
    ]
    const left = await leaveOut(entry, client, { system, og: config.og !== undefined })
    if (left.length)
      log(
        `rust: the server is for ${system} and can't be started here. Made at each request, not now: ${left.join(', ')}`,
      )
  }
  const program = await programOf(config)
  const { dir, app } = await writeCrate(config, log, process.env, features, crates, program, dev)
  // Before cargo, which takes longer to say that something is wrong. The binary renders pages with them below.
  const says = (message: string): void => log(`rust: ${message}`)
  const beside = await buildBeside(config, app.staying, says, program, dev)
  for (const line of (await program?.build(app.called, join(config.outDir, 'server'))) ?? [])
    log(line)
  const { targetDir, jobs, release, binary } = config.rust
  log(`rust: cargo build${release ? ' --release' : ''} (${jobs} jobs)`)
  await cargoBuild(config, crates, dir, { release, target: system ?? 'host', log })
  const ending = isWindows(system ?? thisSystem()) ? '.exe' : ''
  const built = join(
    cargoOut(targetDir, system),
    release ? 'release' : 'debug',
    cargoBinary(config) + ending,
  )
  const out = join(config.outDir, 'server', binary + ending)
  mkdirSync(dirname(out), { recursive: true })
  copyFileSync(built, out)
  chmodSync(out, 0o755)
  return {
    binary: out,
    manifest: join(dir, 'Cargo.toml'),
    stays: stayingLines(config.root, app),
    ...(beside ? { beside } : {}),
  }
}

/**
 * Builds the crate, copies the binary to `dist/server`, prerenders the `prerender` pages with it. `features`: more
 * of `fyrqo-server`'s (`test`: the hooks `loadApp` uses; never in `fyrqo build`).
 */
export async function buildRust(
  config: ResolvedConfig,
  log: (message: string) => void,
  features: readonly string[] = [],
  report?: RenderReport,
): Promise<RustBuild> {
  const system = foreignSystem(config)
  const { stays: _, ...built } = await buildRustServer(config, log, features)
  // The same pages as the TS build (`entries()` included), from the TS bundle's route list;
  // adapter-static renders every page itself.
  const prerendered =
    system || isStatic(config)
      ? []
      : await prerenderPages(
          join(config.outDir, 'server', 'entry.js'),
          join(config.outDir, 'client'),
          log,
          { binary: built.binary, outDir: config.outDir },
          report,
          config.og?.site,
        )
  return { ...built, prerendered }
}

/** One line for each part of the app that a Rust server leaves to JavaScript. */
function stayingLines(root: string, app: RustApp): string[] {
  const [, ...pieces] = besideNotes(root, app.staying)
  return [
    ...pieces.map((line) => line.trim()),
    ...app.clientOnlyIslands.map((island) => `an island for the browser only: ${island}`),
  ]
}

/** What the Rust compiler gets of the app, for a check. */
async function appOptions(
  config: ResolvedConfig,
  crates: CrateInfo[],
  env: BuildEnv,
  dev: boolean,
): Promise<RustAppOptions> {
  const bindings = kindsOfBindings(config)
  return {
    beside: staysBeside(config),
    besideProcesses: config.backend.processes,
    program: (await programOf(config))?.options,
    root: config.root,
    srcDir: config.srcDir,
    ...conventions(config),
    reactive: reactiveModules(),
    crates,
    endpoints: rustApiFiles(config, crates),
    drivers: config.rustDrivers,
    ...(bindings ? { bindings } : {}),
    ...sourceTransform(config, env, dev),
  }
}

/** What of the app would stay JavaScript beside a Rust server, one line for each. No cargo runs. */
export async function staysInRust(config: ResolvedConfig): Promise<string[]> {
  const crates = findCrates(config.root, config.backend.crate, rustTarget(config))
  const options = await appOptions(config, crates, process.env, true)
  try {
    return stayingLines(config.root, await compileRustApp({ ...options, beside: true }))
  } catch (e) {
    if (e instanceof PortableError) return [`every route: ${e.message.split('\n')[0]}`]
    throw e
  }
}

/**
 * `portable: true`: checks that the server-side TS translates to Rust, and that the plugins' Rust halves have the hooks
 * that can refuse a request (no cargo involved).
 * Returns the problem with a code frame, or `null`. `dev`: the check runs next to a dev bundle. `log`: hears what a
 * Rust build says of an app that translates.
 */
export async function checkPortable(
  config: ResolvedConfig,
  env: BuildEnv = process.env,
  dev = false,
  log: (message: string) => void = () => {},
): Promise<string | null> {
  if (!config.portable) return null
  try {
    const crates = findCrates(config.root, config.backend.crate, rustTarget(config))
    const options = await appOptions(config, crates, env, dev)
    const app = await orAlone(config, () => compileRustApp(options))
    rustPlugins(config.plugins, crates, (m) => log(`rust: ${m}`))
    logNotes(config.root, app, log)
    return null
  } catch (e) {
    if (!(e instanceof PortableError || e instanceof RustHalfError)) throw e
    return `Not portable to the Rust runtime (set \`portable: false\` for a TS-only app):\n${e.message}`
  }
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = join(dir, name)
    mkdirSync(dirname(file), { recursive: true })
    // Unchanged files keep their mtime, so cargo rebuilds only what changed.
    if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text)
  }
}

/** Writes `types/rust.d.ts` in the work folder: types for `rust:` imports. */
export function writeRustTypes(workDir: string, crates: CrateInfo[]): void {
  writeFiles(join(workDir, 'types'), { 'rust.d.ts': rustDts(crates) })
}

/** Leaves the C library out of what is made for musl. */
const DYNAMIC = ['-C', 'target-feature=-crt-static']

/**
 * What cargo needs in its environment to make an addon for a system, also on that system itself: Rust puts the C
 * library into everything it makes for musl, and a library that Node loads has to use the one of Node. `env`: what is
 * set already. Cargo takes the flags of one source only, so ours join those of the first that is there, even an empty
 * one. Those for a target also join the ones for it in `.cargo/config.toml`.
 */
export function addonEnv(
  system: System | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  if (!system?.endsWith('-musl')) return {}
  const forTarget = `CARGO_TARGET_${envName(TRIPLES[system])}_RUSTFLAGS`
  const name =
    ['CARGO_ENCODED_RUSTFLAGS', 'RUSTFLAGS'].find((one) => env[one] !== undefined) ?? forTarget
  const between = name === 'CARGO_ENCODED_RUSTFLAGS' ? '\x1f' : ' '
  return { [name]: [...(env[name] ? [env[name]] : []), ...DYNAMIC].join(between) }
}

/**
 * Builds the Node-API addon for the app's `#[fyrqo::export]` functions and copies it to `out`
 * (dev uses a fresh name per build, so the new addon is loaded rather than the cached one).
 */
export async function buildAddon(
  config: ResolvedConfig,
  crates: CrateInfo[],
  out: string,
  options: { release: boolean; system?: System | undefined; log?: (m: string) => void },
): Promise<string> {
  const dir = join(config.workDir, 'addon')
  const name = crateName('fyrqo-addon', dir)
  writeFiles(dir, addonCrate(name, crates, fyrqoDep('fyrqo', localCrates(config.rust.fyrqo))))
  const { targetDir } = config.rust
  const n = crates.reduce((a, c) => a + c.exports.length, 0)
  options.log?.(`rust: building the addon (${n} exported function${n === 1 ? '' : 's'})`)
  const system = options.system === thisSystem() ? undefined : options.system
  await cargoBuild(config, crates, dir, {
    release: options.release,
    target: system ?? 'host',
    label: 'addon',
    env: addonEnv(options.system ?? thisSystem()),
    log: options.log,
  })
  mkdirSync(dirname(out), { recursive: true })
  copyFileSync(cdylibFile(cargoOut(targetDir, system), name, options.release, system), out)
  return out
}

/** Builds the Wasm module (edge targets) and copies it to `out`. Returns the JavaScript it needs, if any (`wasmHost`). */
export async function buildWasm(
  config: ResolvedConfig,
  crates: CrateInfo[],
  out: string,
  log?: (m: string) => void,
): Promise<string | undefined> {
  const dir = join(config.workDir, 'wasm')
  const name = crateName('fyrqo-wasm', dir)
  writeFiles(dir, wasmCrate(name, crates, fyrqoDep('fyrqo', localCrates(config.rust.fyrqo))))
  log?.('rust: building the Wasm module for the edge')
  await cargoBuild(config, crates, dir, { release: true, target: 'wasm', label: 'wasm' })
  const { wasm, glue } = await wasmHost(dir, wasmFile(config, name))
  mkdirSync(dirname(out), { recursive: true })
  copyFileSync(wasm, out)
  return glue
}

/** Extras of the Rust Worker build, from the Cloudflare adapter. */
/**
 * What the build says about a Worker of `gzip` bytes: nothing up to `maxGzip` (default: the free plan's limit),
 * else a warning naming the limit and how to raise it.
 */
export function workerSizeWarning(
  gzip: number,
  maxGzip: number = CLOUDFLARE_WORKER_MAX_GZIP,
): string | undefined {
  if (gzip <= maxGzip) return undefined
  const mib = (bytes: number): string => `${Math.round((bytes / 1024 / 1024) * 10) / 10} MiB`
  return maxGzip === CLOUDFLARE_WORKER_MAX_GZIP
    ? `rust: warning: ${mib(gzip)} gzip is over Cloudflare's ${mib(maxGzip)} free-plan Worker limit (paid plans allow more: set \`maxGzip\` on the cloudflare adapter)`
    : `rust: warning: ${mib(gzip)} gzip is over the adapter's \`maxGzip\` (${mib(maxGzip)})`
}

export interface RustWorkerOptions {
  /** `src/worker.ts`, bundled next to the Wasm; `module` is the entry to bundle (it re-exports the file). */
  user?: { file: string; module: string; classes: string[]; handlers: string[] }
  /** Export `FyrqoChannels` (channels on Durable Objects). */
  channels?: boolean
  /** The jobs' crons and queue (`src/jobs`). */
  jobs?: WorkerJobs
  /** Gzip bytes over which the build warns. Default: the free plan's limit for a Worker. */
  maxGzip?: number
}

/**
 * Builds the app as a Cloudflare Rust Worker into `out/_worker.js/`: `index.js` (a small shim)
 * and `index.wasm` (the app). The directory form is what Pages loads Wasm modules from; Workers
 * use `main = "<out>/_worker.js/index.js"`. Needs `wasm-bindgen` at the version the crate locks.
 */
export async function buildWorker(
  config: ResolvedConfig,
  out: string,
  log: (message: string) => void,
  options: RustWorkerOptions = {},
): Promise<{ worker: string; wasm: string; bytes: number } & RustWorkerExports> {
  const crates = findCrates(config.root, config.backend.crate, 'wasm')
  const server = join(config.outDir, 'server')
  const dir = `${config.rust.genDir}-worker`
  // In the crate: a build is made in a folder with another name each time, and cargo compiles again what names it.
  const data = (file: string): string => join(dir, 'data', file)
  const files = readdirSync(server).filter((file) => file.endsWith('.json'))
  for (const file of files)
    writeFiles(dir, { [`data/${file}`]: readFileSync(join(server, file), 'utf8') })
  const name = crateName('fyrqo-worker-app', dir)
  const code = readFileSync(join(config.rust.genDir, 'src', 'app.rs'), 'utf8')
  writeFiles(
    dir,
    workerCrate(
      localCrates(config.rust.fyrqo),
      crates,
      {
        manifest: data('manifest.json'),
        options: data('options.json'),
        ...(files.includes('operations.json') ? { operations: data('operations.json') } : {}),
        ...(files.includes('channels.json') ? { channels: data('channels.json') } : {}),
        ...(files.includes('jobs.json') ? { jobs: data('jobs.json') } : {}),
      },
      {
        channels: !!options.channels,
        ...(options.jobs ? { jobs: options.jobs } : {}),
        builtins: runtimeFeatures(config, code),
      },
      name,
    ),
  )
  const exported = rustWorkerEntries(crates, !!options.channels, options.jobs)
  writeFiles(dir, { 'src/app.rs': code })
  log(`rust: cargo build --target ${WASM_TARGET} (Cloudflare Worker, ${config.rust.jobs} jobs)`)
  await cargoBuild(config, crates, dir, { release: true, target: 'wasm', label: 'worker' })
  const staging = join(dir, 'bindgen')
  const snippets = await bindgen(
    dir,
    wasmFile(config, name),
    staging,
    'The Cloudflare Rust Worker needs',
  )
  // Optional: shrink with binaryen's wasm-opt when it is installed.
  const wasmOpt = Bun.which('wasm-opt')
  if (wasmOpt)
    await run(
      [
        wasmOpt,
        '-Oz',
        '--enable-bulk-memory',
        '--enable-nontrapping-float-to-int',
        join(staging, 'index_bg.wasm'),
        '-o',
        join(staging, 'index_bg.wasm'),
      ],
      {},
      'wasm-opt',
    )
  renameSync(join(staging, 'index_bg.wasm'), join(staging, 'index.wasm'))
  const rust = { classes: exported.classes, handlers: exported.handlers }
  writeFileSync(join(staging, 'shim.js'), workerShim(snippets, rust, options.user))
  // Unbundled ES modules: the platform's bundler (wrangler) loads `.wasm` imports as modules.
  const dest = join(out, '_worker.js')
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  copyFileSync(join(staging, 'shim.js'), join(dest, 'index.js'))
  copyFileSync(join(staging, 'index_bg.js'), join(dest, 'index_bg.js'))
  for (const s of snippets) {
    mkdirSync(dirname(join(dest, s)), { recursive: true })
    copyFileSync(join(staging, s), join(dest, s))
  }
  if (options.user) {
    // src/worker.ts: bundled for the Worker; `cloudflare:*` modules are the runtime's.
    const result = await hostBundle('cloudflare', {
      entrypoints: [options.user.module],
      format: 'esm',
      minify: true,
      external: ['cloudflare:*'],
    })
    if (!result.success)
      throw new AggregateError(result.logs, `bundling ${options.user.file} failed`)
    writeFileSync(join(dest, RUST_USER_WORKER), await (result.outputs[0] as Blob).text())
  }
  const wasm = join(dest, 'index.wasm')
  copyFileSync(join(staging, 'index.wasm'), wasm)
  const bytes = statSync(wasm).size
  const gzip = gzipSync(readFileSync(wasm)).byteLength
  log(
    `rust: Cloudflare Worker ${Math.round(bytes / 1024)} KB wasm, ${Math.round(gzip / 1024)} KB gzip${wasmOpt ? '' : ' (install binaryen for wasm-opt to shrink it)'}`,
  )
  const warning = workerSizeWarning(gzip, options.maxGzip)
  if (warning) log(warning)
  return { worker: join(dest, 'index.js'), wasm, bytes, ...rust }
}
