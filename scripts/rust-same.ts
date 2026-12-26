/**
 * Whether the compiler still writes the same Rust, to the byte: compiles one set of code with the compiler of a base and
 * with the one of the working tree, and shows the first difference. Without cargo, so it takes seconds.
 *
 *   bun scripts/rust-same.ts                 against the merge base with `main`
 *   bun scripts/rust-same.ts --base <ref>    against another commit
 *
 * The code, always the working tree's: the examples and the starters of `create-fyrqo` as `fyrqo build` compiles them,
 * the example of every rule, every method on every kind of value, random programs (`parity-programs.ts`), and what the
 * compiler's tests compile. A refusal counts as well, with its rule, place and text. `rust-parity-values.ts` and
 * `rust-parity.ts` check that the Rust is right. This checks that it did not change.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { scaffold } from '../packages/create-fyrqo/src/index.ts'
import { EXTRAS } from '../packages/create-fyrqo/src/versions.ts'
import { RUST_RULES } from '../packages/fyrqo/src/compiler/rust/rules/index.ts'
import { TEMPLATES } from './export-templates.ts'
import { methodCalls, Programs } from './parity-programs.ts'
import type { Input, Results } from './rust-same-collect.ts'

const ROOT = resolve(import.meta.dir, '..')
/** Inside the repository, so that what is written there finds its packages, and ignored by git (`.gitignore`). */
const WORK = join(ROOT, '.bench/rust-same')
const SEEDS = 10
const PROGRAMS = 300
/** How much of a line is shown on either side of a difference: a page is one line of Rust. */
const AROUND = 80

/** The place of the first character that `a` and `b` don't share. */
function firstDifference(a: string, b: string): number {
  let at = 0
  while (at < a.length && a[at] === b[at]) at++
  return at
}

/** The first difference between two texts, with the line it is on. */
export function difference(base: string, now: string): string {
  const at = firstDifference(base, now)
  const lineStart = at === 0 ? 0 : base.lastIndexOf('\n', at - 1) + 1
  const start = Math.max(lineStart, at - AROUND)
  const shown = (text: string): string => text.slice(start, at + AROUND).split('\n')[0] ?? ''
  const line = base.slice(0, at).split('\n').length
  return `line ${line}:\n  - ${shown(base)}\n  + ${shown(now)}\n    ${' '.repeat(at - start)}^`
}

export interface Comparison {
  same: boolean
  report: string
}

/** What changed from `base` to `now`. What only `now` has is new, and nothing that changed. */
export function compare(base: Results, now: Results): Comparison {
  const names = Object.keys(base)
  const fresh = Object.keys(now).filter((name) => base[name] === undefined).length
  const added = fresh > 0 ? ` ${fresh} more only in the working tree.` : ''
  const changed = names.filter((name) => base[name] !== now[name])
  const [first] = changed
  if (first === undefined) {
    const refused = names.filter((name) => base[name]?.startsWith('refused: ')).length
    const characters = names.reduce((sum, name) => sum + (base[name]?.length ?? 0), 0)
    return {
      same: names.length > 0,
      report: `the same: ${names.length} results (${refused} refusals), ${characters} characters.${added}`,
    }
  }
  const [was, is] = [base[first] ?? '', now[first]]
  const shown = is === undefined ? 'missing in the working tree' : difference(was, is)
  const others = changed.slice(1, 10).map((name) => `\n  ${name}`)
  const more = others.length > 0 ? `\nAlso:${others.join('')}` : ''
  return {
    same: false,
    report: `${changed.length} of ${names.length} results differ.${added}\n${first}, ${shown}${more}`,
  }
}

function run(cwd: string, cmd: readonly string[], env: Record<string, string> = {}): string {
  const r = Bun.spawnSync([...cmd], { cwd, env: { ...process.env, ...env }, stderr: 'pipe' })
  if (r.exitCode !== 0) throw new Error(`${cmd.join(' ')} failed:\n${r.stdout}${r.stderr}`)
  return r.stdout.toString()
}

/** A copy of an app that a build can write to, with the types and bindings that `fyrqo sync` makes. */
function prepare(dir: string): string {
  run(ROOT, ['bun', join(ROOT, 'packages/fyrqo/bin/fyrqo.ts'), 'sync', '--root', dir])
  return dir
}

function exampleApps(): Record<string, string> {
  const files = run(ROOT, ['git', 'ls-files', '-co', '--exclude-standard', 'examples']).trim()
  for (const file of files.split('\n'))
    if (existsSync(join(ROOT, file))) cpSync(join(ROOT, file), join(WORK, file))
  const apps: Record<string, string> = {}
  for (const name of readdirSync(join(WORK, 'examples'))) {
    const packages = join(ROOT, 'examples', name, 'node_modules')
    if (existsSync(packages)) symlinkSync(packages, join(WORK, 'examples', name, 'node_modules'))
    apps[`examples/${name}`] = prepare(join(WORK, 'examples', name))
  }
  return apps
}

/** The starters of the templates repository, and one with all that `bun create fyrqo` can add. */
function starterApps(): Record<string, string> {
  const all = { dir: 'all-extras', kind: 'app-api', adapter: 'bun', backend: 'ts' } as const
  const starters = [...TEMPLATES, { ...all, extras: [...EXTRAS] }]
  return Object.fromEntries(
    starters.map(({ dir, ...options }) => {
      const to = join(WORK, 'starters', dir)
      scaffold({ name: dir, ...options }, to, '0.0.0')
      return [`starter ${dir}`, prepare(to)]
    }),
  )
}

/** Every method the compiler knows and random programs, each a module with one function. */
export function programs(): Record<string, string> {
  const module = (body: string): string =>
    `async function later(v) { return v }\n${/\bawait\b/.test(body) ? 'async ' : ''}function p(d) {\n${body}\n}`
  const calls = methodCalls().map((body, i): [string, string] => [`method ${i + 1}`, module(body)])
  const random = Array.from({ length: SEEDS }, (_, seed) => {
    const made = new Programs(seed + 1)
    return Array.from({ length: PROGRAMS }, (_, i): [string, string] => [
      `program ${seed + 1}.${i + 1}`,
      module(made.program()),
    ])
  })
  return Object.fromEntries([...calls, ...random.flat()])
}

const ruleExamples = (): Input['examples'] =>
  Object.fromEntries(
    RUST_RULES.flatMap(({ rules }) => rules).flatMap(({ about, example }) =>
      example ? [[`rule ${about}`, example]] : [],
    ),
  )

/** The tests that compile something. */
const compilerTests = (): string[] =>
  [...new Bun.Glob('packages/fyrqo/test/{compiler,cli}/**/*.test.ts').scanSync(ROOT)]
    .filter((file) =>
      /\b(emitModule|compileRustApp|writeRustCrate|checkPortable|compileExample)\b/.test(
        readFileSync(join(ROOT, file), 'utf8'),
      ),
    )
    .sort()

/** The files of `ref`, with the packages installed here and the working tree's part of this comparison. */
function checkout(ref: string): string {
  const dir = join(WORK, 'base')
  const archive = join(WORK, 'base.tar')
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  run(ROOT, ['git', 'archive', '--output', archive, ref])
  run(dir, ['tar', '-xf', archive])
  for (const name of readdirSync(join(ROOT, 'node_modules')))
    if (name !== 'fyrqo')
      symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name))
  const own = 'packages/fyrqo'
  symlinkSync(join(dir, own), join(dir, 'node_modules/fyrqo'))
  symlinkSync(join(ROOT, own, 'node_modules'), join(dir, own, 'node_modules'))
  for (const same of [`${own}/test`, 'scripts/rust-same-collect.ts', 'scripts/rust-same-record.ts'])
    cpSync(join(ROOT, same), join(dir, same), { recursive: true })
  return dir
}

const read = (file: string): Results => JSON.parse(readFileSync(file, 'utf8'))

/** Everything, compiled by the checkout in `dir`. */
async function compiled(dir: string, side: string, input: string): Promise<Results> {
  const [apps, tests] = [join(WORK, `${side}.json`), join(WORK, `${side}-tests.json`)]
  run(dir, ['bun', 'scripts/rust-same-collect.ts', input, apps])
  // A test that fails says so in the test run. Here only what was compiled counts.
  const preload = './scripts/rust-same-record.ts'
  await Bun.spawn(['bun', 'test', '--preload', preload, ...compilerTests().map((f) => `./${f}`)], {
    cwd: dir,
    env: { ...process.env, RUST_SAME_OUT: tests },
    stdout: 'ignore',
    stderr: 'ignore',
  }).exited
  if (!existsSync(tests)) throw new Error(`the compiler's tests did not run in ${dir}`)
  return { ...read(apps), ...read(tests) }
}

if (import.meta.main) {
  const at = process.argv.indexOf('--base')
  const base =
    at < 0 ? run(ROOT, ['git', 'merge-base', 'main', 'HEAD']).trim() : process.argv[at + 1]
  if (!base) throw new Error('usage: bun scripts/rust-same.ts [--base <ref>]')
  rmSync(WORK, { recursive: true, force: true })
  mkdirSync(WORK, { recursive: true })
  try {
    const input: Input = {
      apps: { ...exampleApps(), ...starterApps() },
      examples: ruleExamples(),
      modules: programs(),
    }
    const file = join(WORK, 'input.json')
    writeFileSync(file, JSON.stringify(input))
    const [before, now] = await Promise.all([
      compiled(checkout(base), 'base', file),
      compiled(ROOT, 'now', file),
    ])
    const { same, report } = compare(before, now)
    console.log(`${report}\nCompared with ${base}.`)
    if (!same) process.exitCode = 1
  } finally {
    if (!process.argv.includes('--keep')) rmSync(WORK, { recursive: true, force: true })
  }
}
