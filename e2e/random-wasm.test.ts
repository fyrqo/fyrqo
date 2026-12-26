/**
 * End-to-end: random WebAssembly, which a build makes Rust of (`src/compiler/wasm`). Each program runs in the engine of
 * this process, and as a part of a Rust program that calls it as a server does. Both must give the same bytes, or stop.
 * A difference is shown with the seed that makes the program again.
 */
import { afterAll, expect, test } from 'bun:test'
import { copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { wasmToRust } from '../packages/fyrqo/src/compiler/wasm/index.ts'
import { projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { CASES, randomWasm, runWasm } from '../scripts/random-wasm.ts'

const ROOT = join(import.meta.dir, '..')
const { create, remove } = projects()
const cargo = Bun.which(cargoBin())
/** `FYRQO_RANDOM_PROGRAMS=1000` searches longer, and `FYRQO_RANDOM_SEED=…` makes the programs of an earlier run again. */
const PROGRAMS = Number(process.env.FYRQO_RANDOM_PROGRAMS ?? 120)
const SEED = Number(process.env.FYRQO_RANDOM_SEED ?? Math.floor(Math.random() * 2 ** 31))

afterAll(remove)

test.skipIf(!cargo)(
  `gives the same in Rust as in this engine (seed ${SEED})`,
  async () => {
    if (!cargo) return
    const programs = Array.from({ length: PROGRAMS }, (_, i) => randomWasm(SEED + i))
    const dir = create({
      'Cargo.toml': `[package]
name = "random-wasm"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { path = ${JSON.stringify(join(ROOT, 'crates/fyrqo'))} }

[workspace]
`,
      ...Object.fromEntries(
        programs.map((bytes, i) => [`src/p${i}.rs`, wasmToRust(bytes)] as const),
      ),
      'src/main.rs': `${programs.map((_, i) => `mod p${i};`).join('\n')}

const ALL: &[&fyrqo::wasm::Code] = &[${programs.map((_, i) => `&p${i}::CODE`).join(', ')}];

fn main() {
    for code in ALL {
        for case in 0..${CASES} {
            let said = fyrqo::wasm::output(code, &[case]);
            let hex = |bytes: Vec<u8>| bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
            println!("{}", said.map_or("stopped".into(), hex));
        }
    }
}
`,
    })
    copyFileSync(join(ROOT, 'Cargo.lock'), join(dir, 'Cargo.lock'))
    const target = join(homedir(), '.cache/fyrqo/cargo-target')
    const run = Bun.spawn([cargo, 'run', '-q', '--target-dir', target], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, said] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ])
    expect(await run.exited, said).toBe(0)
    const rust = out.trimEnd().split('\n')
    expect(rust).toHaveLength(PROGRAMS * CASES)
    let ended = 0
    for (const [i, bytes] of programs.entries()) {
      const module = new WebAssembly.Module(bytes)
      for (let at = 0; at < CASES; at++) {
        const found = runWasm(module, at)
        const here = found ? Buffer.from(found).toString('hex') : 'stopped'
        if (found) ended++
        const where = `program ${SEED + i}, case ${at}`
        expect(`${where}: ${rust[i * CASES + at]}`).toBe(`${where}: ${here}`)
      }
    }
    // Otherwise the programs would show little.
    expect(ended).toBeGreaterThan((PROGRAMS * CASES) / 4)
  },
  900_000,
)
