/**
 * Compares what portable TypeScript gives in JavaScript and compiled to Rust: every method the Rust build knows, on
 * every kind of value, and random programs (`parity-programs.ts`, `parity-loops.ts`, `parity-patterns.ts`). Both sides
 * run the same source, which also writes down its own answers, so nothing here knows how a value looks on either side.
 *
 * Run: bun scripts/rust-parity-values.ts [--seed 1] [--programs 200] [--loops 100] [--patterns 200] [--values 40]
 */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { emitModule, scanModule } from '../packages/fyrqo/src/compiler/rust/index.ts'
import { CHANGES } from './parity-changes.ts'
import { FORMS, FORMS_AROUND } from './parity-forms.ts'
import { GLOBALS } from './parity-globals.ts'
import { Loops } from './parity-loops.ts'
import { HARD, Patterns } from './parity-patterns.ts'
import { methodCalls, Programs, random } from './parity-programs.ts'

const ROOT = resolve(import.meta.dir, '..')
/** The programs of one run end within this time, on each side. */
const TIME_LIMIT = 30_000
/** So many programs are one program of Rust: what rustc needs in memory and time grows faster than their number. */
const IN_ONE = 300
const SHOWN = 10

const { values: flags } = parseArgs({
  options: {
    seed: { type: 'string', default: '1' },
    programs: { type: 'string', default: '200' },
    loops: { type: 'string', default: '100' },
    patterns: { type: 'string', default: '200' },
    values: { type: 'string', default: '40' },
  },
})

/** Portable code around the programs: values JSON has no words for, and an answer as text. */
const AROUND = `
async function later(value) { return value }
function revive(v) {
  if (v === '$undefined') return undefined
  if (v === '$NaN') return NaN
  if (v === '$Infinity') return Infinity
  if (v === '$-0') return -0
  if (Array.isArray(v)) return v.map((x) => revive(x))
  if (v === null || typeof v !== 'object') return v
  return Object.entries(v).reduce((o, [k, x]) => ({ ...o, [k]: revive(x) }), {})
}
function show(v) {
  if (v === undefined || v === null || typeof v === 'boolean') return String(v)
  if (typeof v === 'number') return v === 0 && 1 / v < 0 ? '-0' : String(v)
  if (typeof v === 'string') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map((x) => show(x)).join(', ') + ']'
  return '{' + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ': ' + show(x)).join(', ') + '}'
}
export async function answer(at, given) {
  try {
    return show(await run(at, revive(given)))
  } catch (e) {
    return 'throws a ' + e.name
  }
}
`

/** Names of an app that differ in letters which no Rust name has, or in what the compiler writes itself. */
const NAMES = String.raw`
let start = 1
let start_init = [2].map((n) => n)
let $s = 3
let _ds = 4
const $c = 'a$'
const _dc = 'a_d'
const c_0 = 'c0'
const c_00 = 'c00'
const caf\u00e9 = [1].map((n) => n)
const cafe\u0301 = [2].map((n) => n)
const $minus = ($n, _dn, _0dn) => [$n - _dn, _dn - _0dn, $n]
const _dminus = ($a, _da) => { const _0 = $a; const _00 = _da; const __0 = [_0, _00].map(($a) => $a + _da); return __0 }
`
const NAMED = [
  'const $d = d; const _dd = [d]; const _0dd = 1; return [$d, _dd, _0dd]',
  'start += 1; start_init = [...start_init, start]; $s += start; _ds -= 1; return [start, start_init, $s, _ds]',
  'return [$minus(5, 3, 1), _dminus(1, 2), $c, _dc, c_0, c_00]',
  'return [caf\u00e9, cafe\u0301].map(($x, _dx) => [$x, _dx])',
  "let $t = ''; let _dt = 'b'; for (const $i of [1, 2]) for (const _di of [3, 4]) { $t += $i; _dt += _di } return $t + _dt",
  "const { a: $p = 1, b: _dp = 2 } = { b: 3 }; try { throw new Error('x') } catch ($e) { const _de = 'y'; return [$p, _dp, $e.message, _de] }",
]

/** Loops as apps write them. */
const COLLECTIONS = [
  'const s = new Set(d.xs); return [s.size, [...s], s.has(d.i), s.has(d.xs[0]), s.delete(d.xs[0]), [...s], s.size]',
  'const s = new Set(d.s); let out = []; for (const x of s) out = [...out, x]; return [out, [...s.entries()], [...s.keys()], [...s.values()]]',
  'const m = new Map(); for (const x of d.xs) m.set(x, (m.get(x) ?? 0) + 1); return [[...m], [...m.keys()], [...m.values()], [...m.entries()], m.size]',
  "const m = new Map(Object.entries(d.o)); m.set('k', d.a); m.delete('x'); m.set('x', 1); let t = ''; for (const [k, v] of m) t += k + v; return [t, m.get('none'), m.has('k')]",
  'const m = new Map(d.xs.map((x, i) => [x, i])); return [...d.ys, ...d.xs, NaN, -0, 0, null, undefined].map((x) => m.get(x) ?? -1)',
  'const a = [1]; const o = {}; const m = new Map([[a, 1], [o, 2], [[1], 3], [NaN, 4], [-0, 5]]); return [m.get(a), m.get([1]), m.get(o), m.get({}), m.get(NaN), m.get(0), [...m.keys()].map((k) => (k === 0 ? 1 / k > 0 : 0))]',
  'try { return [...new Set(d.a)] } catch (e) { return e.name }',
  'try { return [...new Map(d.a)] } catch (e) { return e.name }',
  'const m = new Map([[1, 2]]); const n = new Map(m); n.set(1, 3); m.clear(); return [[...m], [...n], new Set(n.keys()).size, new Map(m).size]',
  'const seen = new Set(); return d.ys.concat(d.xs).filter((x) => { if (seen.has(x)) return false; seen.add(x); return true }).concat(seen.size)',
  'const m = new Map(); try { m.set(1, 1); if (d.yes) throw new Error(); m.set(2, 2) } catch { m.set(3, 3) } finally { m.delete(1) } return [...m]',
  'const s = new Set(d.xs); for (const x of [...s]) { s.delete(x); s.add(d.s) } let i = 0; while (i < s.size) i++; return [i, ...s]',
]
/** Changes of a `Map` and a `Set` in any order, with keys that are alike in one way or another. */
function changes(at: number): string {
  const next = random(at)
  const pick = (from: readonly string[]): string => from[Math.floor(next() * from.length)] ?? ''
  const keys = [
    '0',
    '-0',
    "'0'",
    'NaN',
    '1',
    "'1'",
    'null',
    'undefined',
    "''",
    'true',
    'd.i',
    'd.a',
    'd.xs',
    'd.s',
    'd.o',
  ]
  const steps = Array.from({ length: 24 }, () => {
    const key = pick(keys)
    return pick([
      ...[
        `n += 1; m.set(${key}, n)`,
        `n += 1; m.set(${key}, n)`,
        `m.delete(${key})`,
        `out += m.delete(${key})`,
      ],
      ...[`s.add(${key})`, `s.delete(${key})`, `out += ' ' + s.has(${key}) + m.has(${key})`],
      ...[
        `m.set(${key}, m.get(${pick(keys)}))`,
        `out += [...m.values()].join()`,
        `out += s.size + m.size`,
      ],
      ...(next() < 0.1 ? ['m.clear()', 's.clear()'] : []),
    ])
  })
  return `const m = new Map(); const s = new Set(); let n = 0; let out = '';\n${steps.join('; ')}\nreturn [out, [...m], [...s], m.size, s.size]`
}

const LOOPS = [
  "const t = d.s + d.t; let n = 0; for (let i = 0; i < t.length; i++) if (t[i] === ',' || t[i] !== t[0]) n++; return n",
  "const t = '😀' + d.s; let all = []; for (let i = -1; i <= t.length; i += 0.5) all = [...all, t[i] === undefined, t[i] === 'a']; return all",
  'const xs = d.xs; const n = d.a; let sum = 0; for (let i = 0; i < xs.length; i++) sum += xs[i] ?? 0; for (let i = 0; i < n; i++) { if (i > 9) break; sum += i * n } return sum',
  'const xs = d.a; let sum = 0; try { for (let i = 0; i < 3; i++) sum += xs[i] } catch (e) { return e.name } return sum',
  "let n = 0; for (let i = 0; i < d.s.length; i++) if (d.s[i] === ',' || d.t[i] === d.s[i]) n++; return n",
  "const t = d.s + '😀é' + d.t; let out = ''; for (let i = t.length - 1; i >= 0; i--) out += t[i] + i; return [out.length, t.length]",
  'let sum = 0; for (let i = 0; i < d.xs.length; i++) sum += d.xs[i]; return sum',
  'const n = Math.abs(d.i) + 20; let all = []; for (let a = 2; a <= n; a++) { let is = true; for (let b = 2; b * b <= a; b++) { if (a % b === 0) { is = false; break } } if (is) all = [...all, a] } return all',
  'let a = 48; let b = Math.abs(d.i) * 6 + 18; while (b) { const rest = a % b; a = b; b = rest } return a',
  'let k = 0; let at = -1; do { k++; if (k === 2) continue; at = d.xs.indexOf(d.ys[k]) } while (at < 0 && k < 5); return [k, at]',
  'let tries = 0; for (;;) { try { tries++; if (tries < 3) throw new Error(String(tries)); break } catch (e) { if (d.yes) continue; return e.message } finally { tries += 10 } } return tries',
  'let t = 0; row: for (let y = 0; y < 5; y++) { for (let x = 0; x < 5; x++) { if (x * y === d.i) continue row; if (x + y > 6) break row; t += x } t += 100 } return t',
  'let left = 3; const all = d.xs.map((x) => { while (left > 0) { left--; if (left % 2) return [x, left] } return x }); return [all, left]',
]

/** The text of numbers: random ones of each kind that a runtime may have a quicker way for, and those at the edges. */
function numbers(at: number): string {
  const next = random(at)
  const whole = (below: number): number => Math.floor(next() * below)
  const bits = new DataView(new ArrayBuffer(8))
  const kinds: (() => number)[] = [
    () => {
      bits.setUint32(0, whole(2 ** 32))
      bits.setUint32(4, whole(2 ** 32))
      return bits.getFloat64(0)
    },
    () => whole(1000),
    () => whole(2 ** 53) * 2 ** whole(12),
    () => whole(2 ** 40) / 1000,
    () => whole(1e6) / 100 + (whole(2) ? 0 : 2 ** -40),
    () => whole(1e4) / 7,
    () => 10 ** (whole(50) - 25) * (1 + whole(3)),
    () => Number(`${whole(1e6)}e-${whole(12)}`),
  ]
  const edges = [0, 1e21, 1e21 - 2 ** 17, 1e-6, 1e-7, 2 ** 53, 2 ** 53 - 1, 2 ** 53 + 2, 5e-324]
  const random200 = Array.from({ length: 200 }, (_, i) => kinds[i % kinds.length]?.() ?? 0)
  const all = [...edges, 1e15, 1e12 + 0.001, 0.1 + 0.2, 1.7976931348623157e308, ...random200]
  const list = all.filter(Number.isFinite).map((n) => (Object.is(n, -0) ? '-0' : String(n)))
  return `return [NaN, 1 / 0, -0, ${list.join(', ')}].map((n) => [String(n), \`\${-n}\`, 'n' + n / 8, n])`
}

const programs = new Programs(Number(flags.seed))
const bodies = [
  ...methodCalls(),
  ...NAMED,
  ...LOOPS,
  ...COLLECTIONS,
  ...GLOBALS,
  ...CHANGES,
  ...FORMS,
  ...HARD,
]
for (let i = 0; i < 60; i++) bodies.push(changes(Number(flags.seed) * 1000 + i))
for (let i = 0; i < 10; i++) bodies.push(numbers(Number(flags.seed) * 1000 + i))
for (let i = 0; i < Number(flags.programs); i++) bodies.push(programs.program())
const loops = new Loops(Number(flags.seed))
for (let i = 0; i < Number(flags.loops); i++) bodies.push(loops.program())
const patterns = new Patterns(Number(flags.seed))
for (let i = 0; i < Number(flags.patterns); i++) bodies.push(patterns.program())
const given = Array.from({ length: Number(flags.values) }, () =>
  Object.assign({}, programs.value(), { u: patterns.text() }),
)
/** Only a program that awaits is `async`: a function that may wait for a thousand others takes rustc gigabytes. */
const waits = (body: string): boolean => /\bawait\b/.test(body)
/** The parts that are compiled each by itself: the numbers of their programs. */
const parts = Array.from({ length: Math.ceil(bodies.length / IN_ONE) }, (_, part) =>
  [...bodies.keys()].slice(part * IN_ONE, (part + 1) * IN_ONE),
)
const sourceOf = (part: readonly number[]): string => {
  const own = part.map((i) => ({ i, body: bodies[i] ?? '' }))
  return [
    FORMS_AROUND,
    AROUND,
    NAMES,
    ...own.map(({ i, body }) => `${waits(body) ? 'async ' : ''}function p${i}(d) {\n${body}\n}`),
    `async function run(at, d) {\nswitch (at) {\n${own.map(({ i, body }) => `case ${i}: return ${waits(body) ? 'await ' : ''}p${i}(d)`).join('\n')}\n}\n}`,
  ].join('\n')
}

/** What answer number `n` is the answer of: the program and the value it got. */
const asked = (n: number): string =>
  `${bodies[Math.floor(n / given.length)]}\n  with d = ${JSON.stringify(given[n % given.length])}`

/** The program that answers for the Rust side: what `answer` gives, a line of JSON each, written as soon as it is known. */
const main = (code: string, part: readonly number[]): string => `#![allow(warnings)]
${code}
use fyrqo::Value;
use std::future::Future;
use std::task::{Context, Poll, Waker};
fn main() {
    let text = std::io::read_to_string(std::io::stdin()).unwrap();
    let given = fyrqo::js::parse(&text).unwrap();
    for at in ${part[0] ?? 0}..${(part.at(-1) ?? -1) + 1} {
        for d in given.items() {
            let mut answer = std::pin::pin!(m_values::f_answer(Value::from(at), d.clone()));
            let Poll::Ready(answer) = answer.as_mut().poll(&mut Context::from_waker(Waker::noop())) else { panic!() };
            println!("{}", answer.unwrap_or_else(|e| Value::str(format!("{e:?}"))).to_json().unwrap());
        }
    }
}
`

function rust(dir: string): string[] {
  mkdirSync(join(dir, 'src/bin'), { recursive: true })
  for (const [n, part] of parts.entries()) {
    const code = emitModule(scanModule(join(dir, 'values.ts'), 'values.ts', sourceOf(part)), {
      resolve: () => undefined,
    })
    writeFileSync(join(dir, `src/bin/parity-values-${n}.rs`), main(code, part))
  }
  writeFileSync(
    join(dir, 'Cargo.toml'),
    `[package]
name = "fyrqo-parity-values"
version = "0.0.0"
edition = "2024"
[workspace]
[dependencies]
fyrqo = { path = ${JSON.stringify(join(ROOT, 'crates/fyrqo'))}, default-features = false, features = ["renderer", "patterns"] }
[profile.dev]
debug = false
`,
  )
  // The versions the workspace tests with.
  copyFileSync(join(ROOT, 'Cargo.lock'), join(dir, 'Cargo.lock'))
  const target = process.env.CARGO_TARGET_DIR ?? join(ROOT, 'target')
  const build = Bun.spawnSync(['cargo', 'build', '--quiet'], {
    cwd: dir,
    env: { ...process.env, CARGO_TARGET_DIR: target },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if (build.exitCode !== 0) throw new Error('cargo build failed')
  return parts.flatMap((part, n) => {
    const run = Bun.spawnSync([join(target, `debug/parity-values-${n}`)], {
      stdin: Buffer.from(JSON.stringify(given)),
      stderr: 'inherit',
      timeout: TIME_LIMIT,
    })
    const lines = run.stdout.toString().split('\n').slice(0, -1)
    if (run.exitCode !== 0)
      throw new Error(
        `the Rust side ended with ${run.signalCode ?? run.exitCode} in\n${asked((part[0] ?? 0) * given.length + lines.length)}`,
      )
    return lines.map((line) => String(JSON.parse(line)))
  })
}

async function typescript(dir: string): Promise<string[]> {
  const until = Date.now() + TIME_LIMIT
  const answers: string[] = []
  for (const [n, part] of parts.entries()) {
    const file = join(dir, `values-${n}.ts`)
    writeFileSync(file, sourceOf(part))
    const { answer }: { answer: (at: number, given: unknown) => Promise<string> } = await import(
      file
    )
    for (const at of part)
      for (const d of given) {
        if (Date.now() > until)
          throw new Error(`the TypeScript side ran out of time in\n${asked(answers.length)}`)
        answers.push(await answer(at, d))
      }
  }
  return answers
}

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-parity-values-'))
let differ = 0
try {
  const want = await typescript(dir)
  const got = rust(dir)
  for (const at of bodies.keys()) {
    const wrong = given.findIndex((_, i) => {
      const n = at * given.length + i
      return want[n] !== got[n]
    })
    if (wrong < 0) continue
    differ++
    const n = at * given.length + wrong
    if (differ <= SHOWN)
      console.log(`\n${asked(n)}\n  TypeScript: ${want[n]}\n  Rust:       ${got[n]}`)
  }
  console.log(
    `${want.length} answers of ${bodies.length} programs compared (seed ${flags.seed}), ${differ || 'no'} program${differ === 1 ? '' : 's'} differ${differ === 1 ? 's' : ''}`,
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.exit(differ ? 1 : 0)
