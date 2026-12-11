/**
 * The checks CI runs on a pull request, run here before the push. A failure there costs a round trip of ten
 * minutes and a second push; the same failure here costs the step.
 *
 *   bun run preflight            CI's main job: generated files, lint, types, tests with coverage, sizes
 *   bun run preflight --rust     and the Rust job (fmt, clippy, tests, wasm32) with the TS ↔ Rust parity run
 *   bun run preflight --e2e      and the browser and adapter tests (Chrome; CHROME_PATH)
 *   bun run preflight --codeql   and GitHub's code scanning (`scripts/codeql.ts`; needs the CodeQL CLI)
 *
 * Every step runs, also after one has failed, and the list at the end names the failures. Each step's output is
 * in `.preflight/<step>.log`. `PREFLIGHT_WRAP` is put in front of every command (a memory limit, a lock).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')
const LOGS = join(ROOT, '.preflight')
const wrap = (process.env.PREFLIGHT_WRAP ?? '').split(' ').filter(Boolean)
const flags = new Set(process.argv.slice(2))

interface Step {
  name: string
  cmd: string[]
}

/** The commit the branch left `main` at: what CI compares a pull request with. */
function base(): string | undefined {
  const found = Bun.spawnSync(['git', 'merge-base', 'HEAD', 'origin/main'], { cwd: ROOT })
  const sha = found.stdout.toString().trim()
  return found.exitCode === 0 && sha ? sha : undefined
}

const steps: Step[] = [
  { name: 'install', cmd: ['bun', 'install', '--frozen-lockfile'] },
  { name: 'gen-check', cmd: ['bun', 'run', 'gen:check'] },
  { name: 'lint', cmd: ['bun', 'run', 'lint'] },
  { name: 'typecheck', cmd: ['bun', 'run', 'typecheck'] },
]
const from = base()
// A feature changeset needs a docs/guide change in the same pull request (CI runs this on pull requests).
if (from) steps.push({ name: 'feature-docs', cmd: ['bun', 'scripts/feature-docs.ts', from] })
steps.push(
  // With coverage and its thresholds, as CI runs them: plain `bun run test` passes where this fails.
  { name: 'test', cmd: ['bun', 'run', 'test:coverage'] },
  { name: 'size', cmd: ['bun', 'run', 'size'] },
)
if (flags.has('--rust'))
  steps.push(
    { name: 'cargo-fmt', cmd: ['cargo', 'fmt', '--all', '--check'] },
    {
      name: 'clippy',
      cmd: ['cargo', 'clippy', '--workspace', '--all-targets', '--', '-D', 'warnings'],
    },
    { name: 'cargo-test', cmd: ['cargo', 'test', '--workspace'] },
    {
      name: 'wasm32',
      cmd: ['cargo', 'build', '-p', 'fyrqo', '--target', 'wasm32-unknown-unknown'],
    },
    {
      name: 'clippy-worker',
      cmd: [
        'cargo',
        'clippy',
        '-p',
        'fyrqo-worker',
        '--target',
        'wasm32-unknown-unknown',
        '--',
        '-D',
        'warnings',
      ],
    },
    { name: 'parity', cmd: ['bun', 'run', 'e2e:rust'] },
  )
if (flags.has('--e2e')) steps.push({ name: 'e2e', cmd: ['bun', 'run', 'e2e'] })
if (flags.has('--codeql')) steps.push({ name: 'codeql', cmd: ['bun', 'scripts/codeql.ts'] })

mkdirSync(LOGS, { recursive: true })
const failed: string[] = []
for (const { name, cmd } of steps) {
  const started = performance.now()
  const run = Bun.spawnSync([...wrap, ...cmd], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
  const log = join(LOGS, `${name}.log`)
  writeFileSync(log, `$ ${cmd.join(' ')}\n${run.stdout.toString()}${run.stderr.toString()}`)
  const seconds = Math.round((performance.now() - started) / 1000)
  const ok = run.exitCode === 0
  if (!ok) failed.push(name)
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name} (${seconds}s)${ok ? '' : `  → ${log}`}`)
}
if (failed.length > 0) {
  console.log(`PREFLIGHT FAILED: ${failed.join(' ')}`)
  process.exit(1)
}
console.log('PREFLIGHT OK')
