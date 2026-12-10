/**
 * Static-site parity: builds an adapter-static example with the TS runtime and with the Rust
 * runtime, and checks every generated file is byte-identical.
 * Run: bun scripts/rust-static-parity.ts [exampleDir]
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const dir = resolve(process.argv[2] ?? 'examples/blog')
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')
const out = join(dir, 'dist', 'static')

const build = (runtime: string): void => {
  const b = Bun.spawnSync(['bun', cli, 'build', '--runtime', runtime], {
    cwd: dir,
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (b.exitCode !== 0) process.exit(b.exitCode ?? 1)
}

const files = (root: string): string[] =>
  readdirSync(root, { recursive: true })
    .map(String)
    .filter((f) => statSync(join(root, f)).isFile())
    .sort()

build('rust')
const rust = mkdtempSync(join(tmpdir(), 'fyrqo-static-rust-'))
cpSync(out, rust, { recursive: true })
build('ts')

const a = files(out)
const b = files(rust)
let failed = 0
for (const f of new Set([...a, ...b])) {
  const x = a.includes(f) ? readFileSync(join(out, f)) : null
  const y = b.includes(f) ? readFileSync(join(rust, f)) : null
  const same = x !== null && y !== null && x.equals(y)
  if (!same) failed++
  console.log(
    `${same ? '✓' : '✗'} ${relative(dir, join(out, f))}${x === null ? ' (Rust only)' : y === null ? ' (TS only)' : ''}`,
  )
}
rmSync(rust, { recursive: true, force: true })
console.log(failed ? `\n${failed} file(s) differ` : '\nTS and Rust static output match')
process.exit(failed ? 1 : 0)
