/** The Duoryn that functions of the app become. `e2e/duoryn-parity.test.ts` runs it. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { ANSWER, PLAIN, readError } from '../../src/compiler/duoryn/errors.ts'
import { Files } from '../../src/compiler/duoryn/links.ts'
import {
  type Callers,
  type DuorynModule,
  duorynModules,
  writeDuoryn,
} from '../../src/compiler/duoryn/module.ts'
import { DUORYN_RULES } from '../../src/compiler/duoryn/rules.ts'
import { questionsOf } from '../../src/compiler/duoryn/scan.ts'
import { askTypes } from '../../src/compiler/targets/checker.ts'
import { type Type, typeText } from '../../src/compiler/targets/types.ts'
import { wrongStatus } from '../../src/router/answers.ts'
import { EDGE_NAMES, EDGES } from './duoryn-edges.ts'
import { CALLS, EXAMPLES } from './duoryn-examples.ts'

const root = resolve(import.meta.dir, '../..')

/** The file of an example. What shows something of a page is a component. */
const fileOf = (source: string, i: number): string =>
  join(root, `example-${i}.${source.includes('</') ? 'tsx' : 'ts'}`)

/** The modules of these files, which the compiler is asked about at once. */
async function modules(sources: readonly string[], callers?: Callers): Promise<DuorynModule[]> {
  const files = new Map(sources.map((source, i) => [fileOf(source, i), source]))
  return [...(await duorynModules(root, files, [], callers)).values()]
}

async function moduleOf(source: string, callers?: Callers): Promise<DuorynModule> {
  const [module] = await modules([source], callers)
  if (!module) throw new Error('The compiler gave nothing.')
  return module
}

/** The function `name` of the module, without the others. */
const functionIn = ({ code = '' }: DuorynModule, name: string): string =>
  code
    .split('\n\n')
    .find((part) => new RegExp(`^(private )?fn f_${name}\\(`).test(part))
    ?.trimEnd() ?? ''

const why = ({ stays }: DuorynModule): Record<string, string> =>
  Object.fromEntries([...stays].map(([name, { line, reason }]) => [name, `${line}: ${reason}`]))

const lines = (...code: string[]): string => code.join('\n')

test('a function over a list of records', async () => {
  const module = await moduleOf(`
export interface Line { cents: number; quantity: number; note?: string }
export function total(lines: Line[], coupon: string | null): number {
  let sum = 0
  for (const line of lines) sum += line.cents * line.quantity
  if (coupon === 'HALF') return Math.floor(sum / 2)
  return sum
}`)
  expect(module.code).toBe(
    lines(
      'record R_Line { f_cents: Float as "cents", f_quantity: Float as "quantity", f_note: Option<Text> as "note" }',
      '',
      'fn f_total(_lines: List<R_Line>, _coupon: Option<Text>) -> Float {',
      '    var _sum = 0.0',
      '    for _line in _lines {',
      '        _sum = (_sum + (_line.f_cents * _line.f_quantity))',
      '    }',
      '    if (_coupon == Some("HALF")) {',
      '        return floor((_sum / 2.0))',
      '    }',
      '    return _sum',
      '}',
      '',
    ),
  )
})

test('what only counts is a whole number, and what does not is none', async () => {
  const module = await moduleOf(`
export const last = (xs: string[]) => { for (let i = xs.length - 1; i >= 0; i--) if (i % 2 === 1) return xs[i] ?? ''; return '' }
export const half = (up: number) => { let n = 0; for (let i = 1; i < up; i *= 2) n += 0.5; return n }
export const from = (up: number) => { let i = 0; while (i < up) i += up; return i }
export const never = (xs: number[]) => { let i = -0; for (const x of xs) i += x; return i }`)
  expect(functionIn(module, 'last')).toBe(
    lines(
      'fn f_last(_xs: List<Text>) -> Text {',
      '    var _i = (_xs.len - 1)',
      '    while (_i >= 0) {',
      '        if (js_rest(_i, 2) == 1.0) {',
      '            return (match js_item(_xs, _i) { Some(_some) { _some } None { "" } })',
      '        }',
      '        _i = (_i - 1)',
      '    }',
      '    return ""',
      '}',
    ),
  )
  for (const name of ['half', 'from', 'never'])
    expect(functionIn(module, name)).not.toMatch(/toFloat|= \(?-?\d+\)?$/m)
})

test('callbacks, defaults, missing values and text', async () => {
  const module = await moduleOf(`
export const evens = (xs: number[]) => xs.filter((x) => x > 1).map((x) => ({ x }))
export const at = (xs: string[], i = 0) => xs[i] ?? 'none'
export const greet = (name?: string) => \`Hello \${name?.trim() ?? 'you'}\`
export const places = (xs: string[]) => xs.map((x, i) => \`\${i}\${x}\`)`)
  expect(functionIn(module, 'evens')).toContain(
    'return _xs.filter(_x => (_x > 1.0)).map(_x_2 => R_fields { f_x: _x_2 })',
  )
  expect(functionIn(module, 'at')).toBe(
    lines(
      'fn f_at(_xs: List<Text>, _p1: Option<Float>) -> Text {',
      '    let _part = (match _p1 { Some(_some) { _some } None { 0.0 } })',
      '    return (match js_at(_xs, _part) { Some(_some_2) { _some_2 } None { "none" } })',
      '}',
    ),
  )
  expect(functionIn(module, 'greet')).toContain('Some(js_trim(_some))')
  // Duoryn's `map` has no position, so this one is a loop.
  expect(functionIn(module, 'places')).toContain('_i += 1')
  expect(module.code).not.toContain('js_fixed')
})

test('what is thrown leaves each function that calls it', async () => {
  const module = await moduleOf(`
import { error, notFound } from 'fyrqo/server'
function need(n: number) { if (n < 0) throw new Error('below'); return n }
const half = (n: number) => need(n) / 2
export const both = (n: number) => half(n) + 1
export const gone = (): number => { throw notFound() }
export const denied = (n: number) => { if (n > 1) throw error(403, \`no \${n}\`); return n }`)
  expect(functionIn(module, 'need')).toBe(
    lines(
      'private fn f_need(_n: Float) -> Result<Float> {',
      '    if (_n < 0.0) {',
      String.raw`        return Err(("\u0002" + "below"))`,
      '    }',
      '    return Ok(_n)',
      '}',
    ),
  )
  expect(functionIn(module, 'both')).toContain('return Ok(((f_half(_n)?) + 1.0))')
  expect(functionIn(module, 'gone')).toContain(String.raw`return Err(("\u0001404 " + "Not found"))`)
  expect(functionIn(module, 'denied')).toContain(String.raw`"\u0001403 "`)
  expect([...module.functions].map(([name, f]) => `${name} ${f.throws}`)).toEqual([
    'both true',
    'gone true',
    'denied true',
  ])
})

test('no text of an error can make another one of it', () => {
  const read = (text: string) => readError(text, false)
  for (const text of ['', '400 a', `${ANSWER}400 a`, `${PLAIN}a`, ANSWER, ' ']) {
    expect(read(PLAIN + text)).toEqual({ is: 'error', message: text })
    expect(read(`${ANSWER}404 ${text}`)).toEqual({ is: 'answer', status: 404, message: text })
    // Duoryn ended the function itself: whatever it says, it is no answer.
    expect(readError(text, true)).toEqual({ is: 'stopped', message: text })
  }
  for (const text of ['', 'a', '400 a', '1 2', ANSWER, `${ANSWER}400`])
    expect(read(text)).toEqual({ is: 'error', message: text })
  // The number that the code gave, which is then no status of a response in JavaScript either.
  for (const status of [99, 600, -1, 1e21, Number.NaN, Number.POSITIVE_INFINITY]) {
    const thrown = read(`${ANSWER}${status} a`)
    expect(thrown).toEqual({ is: 'answer', status, message: 'a' })
    if (thrown.is === 'answer') expect(wrongStatus(thrown)).toBeInstanceOf(RangeError)
  }
  expect(read(`${ANSWER}200.5 a`)).toEqual({ is: 'answer', status: 200.5, message: 'a' })
})

/** Functions that JavaScript gets something of its own back from, and others that always make what they give. */
const GIVES_BACK = [
  'xs',
  'xs[0]',
  '[xs[0]]',
  '[...xs]',
  'xs.filter((x) => x.n > 1)',
  'xs.find((x) => x.n > 1)',
  'xs.map((x) => ({ x }))',
  'xs.map((x) => { if (x.n > 1) return x; return { n: 1, tags: [] } })',
  'xs.flatMap((x) => [x])',
  'xs.map((x) => x.tags)',
  'xs.map((x) => ({ ...x }))',
  'xs.reduce((a, x) => (x.n > 1 ? x : a), { n: 1, tags: [] as string[] })',
  '{ all: xs.slice(1) }',
  'xs.length > 1 ? xs[1] : null',
  'xs[1] ?? { n: 1, tags: [] }',
  'BASE',
  'BASE.tags',
  'through(xs)',
  'through(xs)[0]',
  '[...xs].sort((a, b) => a.n - b.n)',
  '(() => 1) && xs',
]
const MAKES = [
  'xs.length',
  'xs.map((x) => x.n)',
  'xs.map((x) => ({ n: x.n, tags: [...x.tags] }))',
  'xs.flatMap((x) => x.tags)',
  'xs[0]?.tags.slice(1)',
  '[...BASE.tags].reverse()',
  "BASE.tags.filter((t) => t !== 'a')",
  "'a,b'.split(',')",
  'fresh(xs)',
  '{ n: BASE.n, all: [[1]] }',
]

test('JavaScript gets no copy of what it gave, and Duoryn may', async () => {
  const file = (code: string): string => `interface T { n: number; tags: string[] }
const BASE: T = { n: 1, tags: ['a'] }
const through = (xs: T[]) => xs
const fresh = (xs: T[]) => through(xs).map((x) => x.n)
export function f(xs: T[]) { ${code} }
export const g = (xs: T[]) => String(f(xs) === null)`
  const statements = [
    'let a: T[] = []; for (const x of xs) a = [...a, x]; return a',
    'let a: T[] = []; let b: T[] = []; for (const x of xs) { b = a; a = xs; if (x.n > 1) return b } return []',
    'let a: T | null = null; xs.forEach((x) => { a = x }); return [a]',
    'const { tags } = BASE; return tags',
    'const [first] = xs; return first',
  ]
  const codes = [...GIVES_BACK.map((code) => `return ${code}`), ...statements]
  const back = await modules(codes.map(file))
  for (const [i, code] of codes.entries()) {
    expect([code, back[i]?.functions.has('f')]).toEqual([code, false])
    expect(back[i]?.stays.get('f')?.line).toBe(5)
  }
  const makes = [
    ...MAKES.map((code) => `return ${code}`),
    'let a: number[] = []; for (const x of xs) a = [...a, x.n]; return a',
  ]
  const own = await modules(makes.map(file))
  for (const [i, code] of makes.entries()) expect([code, own[i] && why(own[i])]).toEqual([code, {}])
  const inside = await moduleOf(file('return xs'), 'duoryn')
  expect([...inside.functions.keys()]).toEqual(['f', 'g'])
})

test('what the caller has to know of a function', async () => {
  const module = await moduleOf(
    `
interface Item { name: string; note?: string }
function first(items: Item[], or: Item | null): Item | null { return items[0] ?? or }
export { first as head }
export default function count(n = 1): void { if (n > 2) throw new Error('many') }`,
    'duoryn',
  )
  const told = [...module.functions].map(([name, { name: code, params, gives, throws }]) => {
    const text = (type: Type): string => typeText(type)
    return [name, code, params.map(text), text(gives), throws]
  })
  expect(told).toEqual([
    ['head', 'f_first', ['Item[]', 'Item | null'], 'Item | null', false],
    ['default', 'f_count', ['number | undefined'], 'undefined', true],
  ])
})

test('names that mean something in Duoryn, and texts that it wants escaped', async () => {
  const module = await moduleOf(`
export function match(fn: number, record: string, ümlaut: string, $a: number) {
  const type = \`\${fn}\\u202e\${record}\\ufeff\`
  { const type = $a; if (type > 1) return ümlaut }
  return type
}`)
  expect(module.code).toContain(
    'fn f_match(_fn: Float, _record: Text, _ufc_mlaut: Text, _v_0da: Float)',
  )
  expect(module.code).toContain(String.raw`"\u202e"`)
  expect(module.code).toContain('let _type_2 = _v_0da')
})

test('a function stays JavaScript with what it calls, and the others do not', async () => {
  const module = await moduleOf(`
import { rate } from './rates.ts'
const LIMIT = Math.cosh(11)
const odd = (n: number) => Math.cosh(n) === 1
export const a = (n: number) => (odd(n) ? 1 : 2)
export const b = (n: number) => a(n) + 1
export const c = (n: number) => n + 1
export const d = (n: number) => n + LIMIT
export const e = (n: number) => rate(n)
export function* f(n: number) { yield n }`)
  expect([...module.functions.keys()]).toEqual(['c'])
  expect(module.code).toBe('fn f_c(_n: Float) -> Float {\n    return (_n + 1.0)\n}\n')
  expect(why(module)).toMatchObject({
    a: '5: `odd` (line 4) stays JavaScript, so what uses it does too: `Math.cosh()` has no Duoryn form yet.',
    b: '6: `a` (line 5) stays JavaScript, so what uses it does too: in `odd` (line 4), `Math.cosh()` has no Duoryn form yet.',
    d: '8: `LIMIT` (line 3) stays JavaScript, so what uses it does too: `Math.cosh()` has no Duoryn form yet.',
    f: '10: A generator stops between its values, and a function in Duoryn runs to its end.',
    odd: '4: `Math.cosh()` has no Duoryn form yet.',
  })
  // Where the file is not there, TypeScript has said so already.
  expect(why(module).e).toStartWith('9: ')
})

test('a test of a variable that a callback changes is not believed', async () => {
  const change = 'const n = xs.map((x) => { v = null; return x }).length'
  const module = await moduleOf(`
export function a(xs: string[]): string { let v: string | null = 'a'; ${change}; return v.trim() + n }
export function b(xs: string[]): string { let v: string | null = 'a'; ${change}; return \`\${v} \${n}\` }`)
  expect(why(module)).toEqual({
    a: '2: This may be missing (string | null): test it first, or give another value with `??`.',
  })
  expect(functionIn(module, 'b')).toContain('None { "null" }')
})

test('all that is compared with Duoryn, where a compiler is, has a form in it', async () => {
  const [examples, edges] = await modules([EXAMPLES, EDGES], 'duoryn')
  expect(examples && why(examples)).toEqual({})
  expect([...(examples?.functions.keys() ?? [])].sort()).toEqual(Object.keys(CALLS).sort())
  expect(edges && why(edges)).toEqual({})
  expect(edges?.functions.size).toBe(EDGE_NAMES.numbers.length + EDGE_NAMES.texts.length)
})

const GROWS = '`a.push()` changes the list for everybody who has it'
const REFUSED: readonly (readonly [string, string])[] = [
  // JavaScript adds numbers here when the callback has run.
  [
    'export function f(n: number) { let v: string | null = "a"; const m = [n].map((x) => { v = null; return x }); return v + n + m.length }',
    'This may be missing (string | null)',
  ],
  [
    'export function f(xs: number[]) { let v: string | null = "a"; xs.forEach(() => { v = null }); return v + 1 + xs.length }',
    'This may be missing (string | null)',
  ],
  // The place of `a` depends on whether it was there.
  [
    'interface P { a?: number; b: number }\nexport const f = (p: P): P => ({ ...p, a: 1 })',
    'Whether `a` is left out',
  ],
  [
    'interface P { x: number; y: number }\nexport const f = (a: number): P => ({ y: a, x: a })',
    'An object in Duoryn has its fields in the order of its type, which JSON shows: write them as `{ x, y }`.',
  ],
  [
    'export const f = (n: number) => { const none = n > 1 ? null : undefined; return none === null }',
    'This is `null` or `undefined` and never a value',
  ],
  ['export const f = (t: string) => t.replaceAll("a", "$&")', '`.replaceAll()` takes two texts'],
  [
    'export function f(n: number) { let a: number[] = [1]; const b = a; a.push(n); return a.length + b.length }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; const o = { a }; a.push(n); return o }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; const all: number[][] = []; all.push(a); a.push(n); return all }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; const all: number[][] = []; for (let i = 0; i < n; i++) { a.push(i); all.push(a) } return all }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; const b = n > 0 ? a : [n]; a.push(n); return b }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; a.push(n); for (const x of a) if (x < 5) a.push(x + 1); return a }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; const b = [n].map((x) => a.push(x)); return [a, b] }',
    'Duoryn has no form for this: `.push()`',
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; try { a.push(n); return a } finally { a.push(1) } }',
    GROWS,
  ],
  [
    'export function f(n: number) { let a: number[] = [1]; { const a = [n]; a.push(1) } a.push(n); return a }',
    GROWS,
  ],
  ['export function f(n: number) { let a: number[] = [1]; a = [n]; a.push(1); return a }', GROWS],
  ['export function f(a: number[]) { a.push(1); return a }', GROWS],
  ...['splice(0, 1)', 'pop()', 'shift()'].map(
    (way) =>
      [
        `export function f(a: number[]) { a.${way}; return a }`,
        `\`a.${way.split('(')[0]}()\` changes the list for everybody who has it`,
      ] as const,
  ),
  [
    'export const f = (n: number) => { for (const x of [n]) { try { if (x > 1) continue } finally { n++ } } return n }',
    'It works where no `return`',
  ],
  // What it gives is another object than the one that it began with.
  [
    'export const f = (xs: number[]) => xs.reduce<number[]>((all, x) => { all.push(x); return x > 1 ? [x] : all }, [])',
    '`all.push()` changes the list for everybody who has it',
  ],
  ['export const f = (a: number[]) => a.includes(1, 2)', '`.includes()` takes one argument here.'],
  ['export const f = (t: string | null) => t! + "a"', '`!` tells TypeScript a type'],
  ['// @ts-nocheck\nexport const f = (n: number) => n.nope', '`@ts-nocheck` hides'],
  [
    'export const f = (o: { a: number }) => { for (const key in o) return key; return "" }',
    'JavaScript may pass an object with more fields than its type has',
  ],
  [
    'export const f = (xs: number[]) => { let n = 0; all: for (const x of xs) for (const y of xs) { if (y > x) continue all; n++ } return n }',
    'Write the inner loop as a function',
  ],
  [
    'export const f = (n: number) => { var a = n; { var a = 2 } return a }',
    'Duoryn has no form for this: a `var` in a block',
  ],
  // An order only when both sides read the same of one item each, and nothing in it can throw.
  ...[
    'a.x - b.y',
    'a.x - a.y',
    'a.x - a.x',
    'a.x + b.y - (b.x + a.y)',
    'a.x < b.x ? -1 : 0',
    'a.x < b.x ? 1 : a.y > b.y ? -1 : 1',
    '(a.x < b.x ? -1 : 1) || a.y - b.y',
    'need(a.x) - need(b.x)',
    'a.x - b.x || 1',
  ].map(
    (by) =>
      [
        `const need = (n: number) => { if (n > 1) throw new Error('a'); return n }\nexport const f = (all: { x: number; y: number }[]) => [...all].sort((a, b) => ${by}).length`,
        'Sort by numbers of the items',
      ] as const,
  ),
  ['export const f = (xs: boolean[]) => [...xs].sort().join()', 'Sort by numbers of the items'],
  [
    'export const f = (xs: number[]) => xs.sort((a, b) => a - b).length',
    'Duoryn has no form for this: `.reverse()` of a list that has a name.',
  ],
  // What an object from outside has besides the fields of its type would show.
  ...['p', '[p]', '{ all: [p] }', '{ ...p }', 'p.x > 1 ? p : { x: 1 }', 'own(p)'].map(
    (value) =>
      [
        `const own = (p: { x: number }) => p\nexport const f = (p: { x: number }) => JSON.stringify(${value})`,
        'JavaScript may pass an object with more fields',
      ] as const,
  ),
  // The `return` ends the turn of `forEach`, from inside of another loop.
  [
    'export const f = (xs: number[]) => { let n = 0; xs.forEach((x) => { for (const y of xs) { if (y > x) return; n++ } }); return n }',
    'Let the callback give its value outside of the loop',
  ],
  [
    `export const f = (n: number) => { try { if (n > 1) throw new Error('a') } catch (e) { return e instanceof Error ? (e.stack ?? '') : '' } return '' }`,
    'Of an error, Duoryn has the `name`',
  ],
  // Only a call that is waited for where it stands is a plain call.
  ...(
    [
      ['const a = load(n); return await a', 'a call of an async function that nothing waits for'],
      ['load(n); return 1', 'a call of an async function that nothing waits for'],
      [
        'try { return load(n) } catch { return 1 }',
        'a call of an async function that nothing waits',
      ],
      ['return await load(n).then((x) => x + 1)', '`.then()`'],
      ['return await Promise.race([load(1), load(2)])', 'other globals of a JavaScript engine'],
      [
        'return (await fetch("https://a.example/")).status',
        '`await` has a Duoryn form before a call',
      ],
    ] as const
  ).map(
    ([body, about]) =>
      [
        `const load = async (n: number) => n + 1\nexport const f = async (n: number) => { ${body} }`,
        about.startsWith('`await`') ? about : `Duoryn has no form for this: ${about}`,
      ] as const,
  ),
  // A recursion that goes too deep: its error is one that `catch` gets in JavaScript.
  [
    'const g = (n: number): number => { if (n < 0) throw new Error("a"); return n }\nexport const f = (n: number): number => { try { g(n) } catch { return 0 } return n > 9 ? 1 : f(n + 1) }',
    'JavaScript gives `catch` an error when a recursion goes too deep',
  ],
]

test('an error goes to the `try` around it, out of every loop between', async () => {
  const module = await moduleOf(`
const need = (n: number): number => { if (n < 0) throw new Error('below'); return n }
export function f(xs: number[]): string {
  let t = ''
  for (const x of xs) {
    try {
      if (x === 1) continue
      for (const y of xs) t += need(y - x)
    } catch (e) {
      t += e instanceof Error ? e.message : String(e)
    }
  }
  return t
}
export function g(xs: { n: number }[]): string {
  let i = 0
  while (i < 9) i++
  return JSON.stringify([...xs].sort((a, b) => b.n - a.n).map((x) => ({ n: x.n, i })))
}`)
  // Only a function that lets an error out gives a `Result`.
  expect(module.functions.get('f')?.throws).toBe(false)
  expect(functionIn(module, 'f')).toBe(
    lines(
      'fn f_f(_xs: List<Float>) -> Text {',
      '    var _t = ""',
      '    for _x in _xs {',
      '        var _error = None<Text>()',
      '        var _exit = 0',
      '        while true {',
      '            if (_x == 1.0) {',
      '                _exit = 1',
      '                break',
      '            }',
      '            for _y in _xs {',
      '                _t = (_t + js_number((match f_need((_y - _x)) { Ok(_value) { _value } Err(_reason) { _error = Some(_reason); break } })))',
      '            }',
      '            if _error.isSome() { break }',
      '            break',
      '        }',
      '        if _exit == 1 {',
      '            continue',
      '        }',
      '        if _error.isSome() {',
      '            _t = (_t + js_message(js_sure(_error)))',
      '        }',
      '    }',
      '    return _t',
      '}',
    ),
  )
  expect(functionIn(module, 'g')).toBe(
    lines(
      'fn f_g(_xs: List<R_fields>) -> Text {',
      '    var _i = 0',
      '    while (_i < 9) {',
      '        _i = (_i + 1)',
      '    }',
      String.raw`    return ("[" + _xs.sortedBy(_b => ((-_b.f_n) + 0.0)).map(_x => R_fields_2 { f_n: _x.f_n, f_i: toFloat(_i) }).map(_item => (match 0 { else { let _all = _item; ("{" + [("\"n\":" + js_json(_all.f_n)), ("\"i\":" + js_json(_all.f_i))].join(",") + "}") } })).join(",") + "]")`,
      '}',
    ),
  )
})

test('what would differ from JavaScript is refused', async () => {
  const all = await modules(REFUSED.map(([code]) => code))
  for (const [i, [code, reason]] of REFUSED.entries()) {
    const error = all[i]?.stays.get('f')
    expect(error?.reason ?? `not refused: ${code}`).toStartWith(reason)
  }
})

test('a `case` that runs on has what the next one does, in an app whose TypeScript allows it', async () => {
  const file = join(root, 'example.ts')
  const source = `export function f(n: number): string {
  let t = ''
  switch (n) { case 1: t += 'a'; case 2: t += 'b' }
  return t
}`
  const read = new Files(root, new Map()).read(file, source)
  const types = (await askTypes(root, new Map([[file, questionsOf(source, read.scan)]]))).get(file)
  if (!types) throw new Error('The checker gave nothing.')
  const module = writeDuoryn(root, [[read, { ...types, errors: [] }]], [read]).get(file)
  expect(module && why(module)).toEqual({})
})

test('a file that does not parse', async () => {
  await expect(modules(['export const a = (n: number) => {'])).rejects.toThrow('example-0.ts:1:')
})

test('every rule has an example, which it refuses at its line', async () => {
  const rules = DUORYN_RULES.flatMap((rule) =>
    // `duoryn-endpoint.test.ts` has those of endpoints.
    rule.example && rule.example.in !== 'endpoint' ? [{ rule, code: rule.example.code }] : [],
  )
  const all = await modules(rules.map(({ code }) => code))
  expect(all.length).toBeGreaterThan(30)
  for (const [i, { rule, code }] of rules.entries()) {
    const errors = [...(all[i]?.stays.values() ?? [])]
    const error = errors.find((e) => e.rule === rule)
    expect(error?.rule.about ?? `not refused: ${code}`).toBe(rule.about)
    expect(error?.message).toStartWith(`${fileOf(code, i)}:`)
    expect(all[i]?.functions.size).toBe(0)
  }
})

test('nothing else of the compiler loads the type checker', () => {
  // A server in Duoryn is built by files that the command line imports with `import()`.
  const src = join(root, 'src')
  const imports = new Bun.Transpiler({ loader: 'ts' })
  const reached = new Set<string>()
  const follow = (file: string): void => {
    if (reached.has(file) || !file.startsWith(src) || !file.endsWith('.ts')) return
    reached.add(file)
    for (const { kind, path } of imports.scanImports(readFileSync(file, 'utf8')))
      if (kind === 'import-statement' && /^[.#]/.test(path))
        follow(Bun.resolveSync(path, dirname(file)))
  }
  follow(join(src, 'cli/index.ts'))
  follow(join(src, 'cli/cli.ts'))
  expect(reached.size).toBeGreaterThan(50)
  expect(
    [...reached]
      .map((file) => relative(src, file))
      .filter((file) => /duoryn.(build|serve)|checker/.test(file)),
  ).toEqual([])
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  expect(manifest).not.toHaveProperty('dependencies.typescript')
})

test('a type that holds itself is read to its end', async () => {
  const module = await moduleOf(`type Tree = string | number | Tree[]
type Table = string | { [name: string]: Table }
type Pair = number | readonly [string, Pair]
interface Node { name: string | number; inside: readonly Node[]; up: Node | null }
export function tree(x: Tree) { return Array.isArray(x) ? 1 : 0 }
export function table(x: Table) { return x === 'a' ? 1 : 0 }
export function pair(x: Pair) { return x === 1 ? 1 : 0 }
export function node(x: Node) { return x.inside.length + (x.up ? x.up.inside.length : 0) }
`)
  expect([...module.functions.keys()]).toEqual(['node'])
  expect([...module.stays.keys()].sort()).toEqual(['pair', 'table', 'tree'])
})

test('an object changes in place as long as nothing else has it', async () => {
  const part = `type Sums = { n: number; list: number[]; by: Record<string, number[]> }
const start = (): Sums => ({ n: 0, list: [], by: {} })
`
  const works = {
    counts: 'const a = { n: 0 }; a.n = xs.length; a.n += 1; a.n++; return a.n',
    lists:
      'const a: { list: number[] } = { list: [] }; for (const x of xs) a.list.push(x); return a.list.length',
    tables:
      'const by: Record<string, number[]> = {}; for (const x of xs) (by[`k${x}`] ??= []).push(x); return Object.keys(by).length',
    reads: 'const a = { n: 0, m: 1 }; for (const x of xs) { a.n = a.m + x; a.m = a.n }; return a.m',
    later: 'const a = { n: 0 }; a.n = 1; const b = a; return b.n',
    // Another name for the list means the place that it has in the object.
    twoLists:
      'const a: { list: number[] } = { list: [] }; const l = a.list; a.list.push(1); return l.length',
    deeper: 'const a = { b: { n: 0 } }; a.b.n = 1; return a.b.n',
    items: 'const a = xs.map((n) => ({ n })); for (const one of a) one.n *= 2; return a.length',
    copied: 'const a = { b: { n: 0 } }; const c = structuredClone(a); a.b.n = 1; return c.b.n',
  }
  const stays = {
    twoNames: 'const a = { n: 0 }; const b = a; a.n = 1; return b.n',
    moved: 'const a = { b: { n: 0 } }; const b = a.b; a.b = { n: 5 }; b.n = 1; return a.b.n',
    sameItems: 'const one = { n: 0 }; const a = [one, one]; a[0]!.n = 1; return a[1]!.n',
    notNew: 'const l = [{ n: 0 }]; const a = l.filter((x) => x.n < 1); a[0]!.n = 1; return l[0]!.n',
    before: 'const l = [1]; const a = { list: l }; a.list.push(2); return l.length',
    given:
      'const x = [1]; const a: Record<string, number[]> = {}; a.x = x; a.x!.push(2); return x.length',
    inLoop:
      'const all: { n: number }[] = []; const a = { n: 0 }; for (const x of xs) { a.n = x; all.push(a) }; return all.length',
    parameter: 'const s = start(); s.n = 1; return s.n',
    kept: 'const a = { n: 0 }; const f = () => a.n; a.n = 1; return f()',
  }
  const all = Object.entries({ ...works, ...stays })
  const module = await moduleOf(
    part +
      all
        .map(([name, code]) => `export function ${name}(xs: number[]): number { ${code} }`)
        .join('\n'),
  )
  expect([...module.functions.keys()].sort()).toEqual(Object.keys(works).sort())
})
