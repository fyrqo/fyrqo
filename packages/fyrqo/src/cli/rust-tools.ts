/** The tools a build with Rust runs: cargo, and wasm-bindgen for what a Wasm module needs of JavaScript. */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Runs a tool to its end and gives what it printed. What it said of a failure is the error. */
export async function run(
  cmd: string[],
  env: Record<string, string>,
  label: string,
): Promise<string> {
  const proc = Bun.spawn(cmd, { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`${label} failed (exit ${code}):\n${err || out}`)
  return out
}

/** A tool installed with cargo: on PATH, or in ~/.cargo/bin. */
function cargoTool(name: string): string | undefined {
  const home = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? `${name}.exe` : name)
  return Bun.which(name) ?? (existsSync(home) ? home : undefined)
}

export const cargoBin = (): string => cargoTool('cargo') ?? 'cargo'

/** The version a Cargo.lock pins for a package. */
export function lockedVersion(lock: string, name: string): string | undefined {
  const at = lock.indexOf(`name = "${name}"\nversion = "`)
  if (at < 0) return undefined
  const from = at + `name = "${name}"\nversion = "`.length
  return lock.slice(from, lock.indexOf('"', from))
}

/** What a Wasm module asks its host for. */
export const wasmImports = (file: string): { module: string; name: string }[] =>
  WebAssembly.Module.imports(new WebAssembly.Module(readFileSync(file)))

/**
 * Runs wasm-bindgen, at the version the crate in `dir` locks, on the module cargo made of it. `out` then holds
 * `index_bg.wasm`, `index_bg.js` (what it imports) and `snippets/`, the JavaScript its crates bring along, whose
 * paths come back. `what` needs it, in the message when it is not installed.
 */
export async function bindgen(
  dir: string,
  file: string,
  out: string,
  what: string,
): Promise<string[]> {
  const wanted = lockedVersion(readFileSync(join(dir, 'Cargo.lock'), 'utf8'), 'wasm-bindgen')
  const tool = cargoTool('wasm-bindgen')
  const have = tool
    ? (await run([tool, '--version'], {}, 'wasm-bindgen')).trim().split(' ')[1]
    : undefined
  if (!tool || (wanted && have !== wanted))
    throw new Error(
      `${what} wasm-bindgen ${wanted ?? ''}${have ? ` (found ${have})` : ''}:\n  cargo install wasm-bindgen-cli --version ${wanted ?? '<version>'} --locked`,
    )
  rmSync(out, { recursive: true, force: true })
  const options = ['--target', 'bundler', '--out-name', 'index', '--no-typescript', '--out-dir']
  await run([tool, ...options, out, file], {}, 'wasm-bindgen')
  const snippets = existsSync(join(out, 'snippets'))
    ? [...new Bun.Glob('snippets/**/*.js').scanSync(out)].sort()
    : []
  const given = new Set(['./index_bg.js', ...snippets.map((path) => `./${path}`)])
  assertGiven(wasmImports(join(out, 'index_bg.wasm')).filter(({ module }) => !given.has(module)))
  return snippets
}

/** Stops the build at what a Wasm module of the app imports and no JavaScript host has. */
export function assertGiven(imports: readonly { module: string; name: string }[]): void {
  if (imports.length === 0) return
  const names = [...new Set(imports.map(({ module, name }) => `${module}.${name}`))].join(', ')
  throw new Error(
    `The Rust functions of the app need what a host that runs them as WebAssembly does not have: ${names}
  A crate that needs C code or an operating system asks for it. Leave it out of this build, in Cargo.toml under
  [target.'cfg(not(target_arch = "wasm32"))'.dependencies] and in the code with #[cfg(not(target_arch = "wasm32"))].`,
  )
}
