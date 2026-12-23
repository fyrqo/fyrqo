/**
 * Two projects that build at the same time, with one cargo target folder between them, as every project has by
 * default. `cargo` and `wasm-bindgen` are stand-ins here, so that both write what they made before either build reads
 * it: cargo gives its lock on the folder back at that moment.
 */
import { afterAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Writes, for every system, the file cargo makes of the crate: here an empty Wasm module that says which folder it is of. */
const CARGO = `
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
const value = (flag) => process.argv[process.argv.indexOf(flag) + 1]
const dir = dirname(value('--manifest-path'))
const manifest = Bun.TOML.parse(readFileSync(join(dir, 'Cargo.toml'), 'utf8'))
writeFileSync(join(dir, 'Cargo.lock'), 'name = "wasm-bindgen"\\nversion = "0.0.1"\\n')
const target = process.argv.includes('--target') ? value('--target') : ''
const out = join(process.env.CARGO_TARGET_DIR, target, process.argv.includes('--release') ? 'release' : 'debug')
mkdirSync(out, { recursive: true })
const bin = manifest.bin?.[0].name
const lib = manifest.package.name.replaceAll('-', '_')
const files = bin ? [bin, bin + '.exe'] : ['lib' + lib + '.so', 'lib' + lib + '.dylib', lib + '.dll', lib + '.wasm']
const size = dir.length + 1
const wasm = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, (size & 127) | 128, size >> 7, 0, ...Buffer.from(dir)])
for (const file of files) writeFileSync(join(out, file), wasm)
// Both projects have written theirs before either goes on.
const met = join(process.env.CARGO_TARGET_DIR, 'met', basename(dir))
mkdirSync(join(met, Bun.hash(dir).toString(36)), { recursive: true })
while (readdirSync(met).length < 2) await Bun.sleep(5)
`
const BINDGEN = `
import { copyFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
if (process.argv.includes('--version')) console.log('wasm-bindgen 0.0.1')
else {
  const out = process.argv[process.argv.indexOf('--out-dir') + 1]
  mkdirSync(out, { recursive: true })
  copyFileSync(process.argv.at(-1), join(out, 'index_bg.wasm'))
  writeFileSync(join(out, 'index_bg.js'), '')
}
`
/** Builds a project's module in every form, and prints what the file it took says. */
const BUILD = `
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from ${JSON.stringify(join(import.meta.dir, '../../src/cli/config.ts'))}
import { findCrates } from ${JSON.stringify(join(import.meta.dir, '../../src/cli/crates.ts'))}
import { buildAddon, buildWasm, buildWorker } from ${JSON.stringify(join(import.meta.dir, '../../src/cli/rust.ts'))}
const config = await loadConfig(process.argv[2], 'production')
const crates = findCrates(config.root, config.backend.crate)
mkdirSync(join(config.rust.genDir, 'src'), { recursive: true })
writeFileSync(join(config.rust.genDir, 'src', 'app.rs'), '')
// The files of the server build, which the Worker's crate holds.
mkdirSync(join(config.outDir, 'server'), { recursive: true })
const [addon, edge] = ['addon.node', 'addon.wasm'].map((file) => join(config.outDir, file))
await buildAddon(config, crates, addon, { release: false })
await buildWasm(config, crates, edge)
const { wasm } = await buildWorker(config, join(config.outDir, 'cloudflare'), () => {})
console.log(JSON.stringify([addon, edge, wasm].map((file) => readFileSync(file).subarray(12).toString())))
`

test('each build takes the module it made', async () => {
  const work = create({ 'cargo.ts': CARGO, 'wasm-bindgen.ts': BINDGEN, 'build.ts': BUILD })
  const bin = join(work, 'bin')
  mkdirSync(bin)
  for (const tool of ['cargo', 'wasm-bindgen']) {
    const command = `"${process.execPath}" "${join(work, `${tool}.ts`)}"`
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${command} "$@"\n`)
    chmodSync(join(bin, tool), 0o755)
    writeFileSync(join(bin, `${tool}.cmd`), `@${command} %*\r\n`)
  }
  const target = JSON.stringify(join(work, 'target'))
  const project = (): string =>
    create({
      'fyrqo.config.ts': `export default { rust: { targetDir: ${target} } }`,
      'server/Cargo.toml': '[package]\nname = "app-server"\nversion = "0.0.0"\n',
      'server/src/lib.rs': '#[fyrqo::export]\npub fn hello() {}\n',
    })
  const roots = [project(), project()]
  const made = await Promise.all(
    roots.map(async (root) => {
      const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
      const command = [process.execPath, join(work, 'build.ts'), root]
      const build = Bun.spawn(command, { env, stdout: 'pipe', stderr: 'inherit' })
      return JSON.parse((await new Response(build.stdout).text()) || '"no output"')
    }),
  )
  const own = (root: string) => ['addon', 'wasm', 'rust-worker'].map((d) => join(root, '.fyrqo', d))
  expect(made).toEqual(roots.map(own))
  // The names come from the folder, so the next build finds what cargo kept of this one.
  const manifest = (root = '') => readFileSync(join(root, '.fyrqo/addon/Cargo.toml'), 'utf8')
  const [one, two] = roots.map((root) => /^name = "(fyrqo-addon-\w+)"$/m.exec(manifest(root))?.[1])
  expect(one).toBeDefined()
  expect(one).not.toBe(two)
}, 30_000)
