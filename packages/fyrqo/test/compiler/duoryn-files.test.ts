/** Functions in Duoryn that use what other files of the app export, and constants that the app changes. */
import { afterAll, expect, test } from 'bun:test'
import { symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { type DuorynModule, duorynModules } from '../../src/compiler/duoryn/module.ts'
import { projects } from '../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The module of `src/app.ts`. `looked`: files that nothing imports. */
async function moduleIn(
  files: Readonly<Record<string, string>>,
  looked: readonly string[] = [],
): Promise<DuorynModule> {
  const root = create({ 'package.json': '{}', ...files })
  symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'))
  const app = join(root, 'src/app.ts')
  const others = looked.map((name) => join(root, name))
  const module = (
    await duorynModules(root, new Map([[app, files['src/app.ts'] ?? '']]), others)
  ).get(app)
  if (!module) throw new Error('The compiler gave nothing.')
  return module
}

const why = ({ stays }: DuorynModule): Record<string, string> =>
  Object.fromEntries([...stays].map(([name, { line, reason }]) => [name, `${line}: ${reason}`]))

const RATES = `const base = 2
export const rate = base * 1.5
export function half(n: number): number { if (n < 0) throw new Error('below'); return n / 2 }
export const odd = (n: number) => Math.cosh(n) === 1
export let hits = 0
`

test('constants, types and functions of other files, by any way that they are exported', async () => {
  const module = await moduleIn({
    'src/app.ts': `import total, { type Line, half as h, rate, cut } from './lib'
import { loop } from './loop.ts'
export { rate as again } from './lib/rates.ts'
const half = 'a'
export const cost = (lines: Line[], n: number): number => total(lines) * rate + h(n) + half.trim().split('b').length + cut(n)
export const turn = (n: number): number => (n > 0 ? loop(n - 1) : 0)
export { cost as price }`,
    'src/lib/index.ts': `import sum from './total.ts'
export * from './rates.ts'
export type { Line } from './total.ts'
export { sum as default }
export { half as cut } from './rates.ts'`,
    'src/lib/rates.ts': RATES,
    'src/lib/total.ts': `import { rate } from './index.ts'
export interface Line { cents: number; note?: string }
const half = (n: number): number => n
export default function total(lines: Line[]): number { return lines.reduce((sum, l) => sum + half(l.cents) * rate, 0) }`,
    'src/loop.ts': `import { turn } from './app.ts'
export const loop = (n: number): number => turn(n) + 1`,
  })
  expect(why(module)).toEqual({})
  expect([...module.functions].map(([name, of]) => [name, of.name, of.throws])).toEqual([
    ['cost', 'f_cost', true],
    ['turn', 'f_turn', false],
    ['price', 'f_cost', true],
  ])
  // Each once, those of the file itself for others to call.
  expect(module.code?.match(/^(private )?(fn|const|record) \w+/gm)).toEqual([
    'record R_Line',
    'private fn js_trim',
    'private fn js_trimmed',
    'fn f_cost',
    'private const c_rate',
    'private const c_half',
    'private const c_base',
    'fn f_turn',
    'private fn f_total',
    'private fn f_half',
    'private fn f_loop',
    'private fn f_half_2',
  ])
})

test('what has no form in the other file keeps its caller in JavaScript, with the place', async () => {
  const module = await moduleIn({
    'src/app.ts': `import { symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import data from './data.json'
import * as all from './rates.ts'
import { hits, odd, rate } from './rates.ts'
import { plain } from './plain.js'
import { Kind } from './kinds.ts'
import { wrong } from './broken.ts'
export const a = (n: number) => (odd(n) ? 1 : 2)
export const b = (n: number) => a(n) + 1
export const c = () => hits
export const d = () => data.a
export const e = () => Object.keys(all)
export const f = () => join('a', 'b')
export const g = () => plain
export const h = () => String(Kind.One)
export const i = () => wrong
export const ok = () => rate`,
    'src/data.json': '{"a":1}',
    'src/plain.js': 'export const plain = 1',
    'src/kinds.ts': "export enum Kind { One = 'one'.length }",
    'src/broken.ts': 'export const wrong = (',
    'src/rates.ts': RATES,
    'tsconfig.json':
      '{"compilerOptions":{"module":"preserve","allowJs":true,"allowImportingTsExtensions":true,"noEmit":true}}',
  })
  expect([...module.functions.keys()]).toEqual(['d', 'ok'])
  expect(why(module)).toMatchObject({
    a: '9: `odd` (src/rates.ts, line 4) stays JavaScript, so what uses it does too: `Math.cosh()` has no Duoryn form yet.',
    b: '10: `a` (line 9) stays JavaScript, so what uses it does too: in `odd` (src/rates.ts, line 4), `Math.cosh()` has no Duoryn form yet.',
    c: '11: A program in Duoryn has no variables outside of its functions.',
    e: '13: This needs all that `./rates.ts` exports at once: import the names that you use of it, or read them as `all.name`.',
    f: '14: This comes from `node:path`, which is no TypeScript file of the app: the compiler has no code of it.',
    g: '15: `./plain.js` is neither TypeScript nor JSON: write what you use of it as a constant.',
  })
  expect(why(module).h).toStartWith('16: ')
  expect(why(module).i).toStartWith('17: ')
})

const TABLE = `export interface Plan { id: string; price: number; tags: string[] }
export const PLANS: Plan[] = [{ id: 'a', price: 1, tags: [] }]
export const plan = (id: string): number => PLANS.findIndex((p) => p.id === id)`

/** Whether `plan` still reads its table in Duoryn when the app has this code as well, and why not. */
async function reason(code: string, name = 'src/page.tsx'): Promise<string | undefined> {
  const module = await moduleIn({ 'src/app.ts': TABLE, [name]: code }, [name])
  return module.stays.get('PLANS')?.reason
}

test('a constant that code of the app may change stays JavaScript', async () => {
  const changes = [
    "import { PLANS } from './app.ts'\nPLANS.push({ id: 'b', price: 2, tags: [] })",
    "import { PLANS as all } from './app.ts'\nexport const f = () => all.sort()",
    "import { PLANS } from './app.ts'\nexport const f = () => { for (const p of PLANS) p.price++ }",
    "import type { Plan } from './app.ts'\nexport const f = (p: Plan) => { p.price = 3 }",
    'export const f = (p: { price: number }) => { [p.price] = [3] }',
    "import { PLANS } from './app.ts'\nexport const f = () => PLANS.forEach((p) => { delete (p as { price?: number }).price })",
    'export const f = (p: any) => { p.price ||= 3 }',
    'export const f = (p: Record<string, unknown>, k: string) => { p[k] = 1 }',
    'export const f = (tags: string[]) => tags.reverse()',
    "import type { Plan } from './app.ts'\nexport const f = (p: Plan) => { const { tags } = p; tags.length = 0 }",
    "import type { Plan } from './app.ts'\nexport const f = (p: Plan) => Object.assign(p, { price: 2 })",
    "import type { Plan } from './app.ts'\nexport const f = (p: Plan[]) => Array.prototype.sort.call(p)",
    "import type { Plan } from './app.ts'\nexport function f(p: Plan) { let own: Plan = { id: '', price: 1, tags: [] }; own = p; own.price = 2 }",
    // TypeScript lets each of these have a `Plan`, or its tags.
    'export const f = (p: { price: number | string }) => { p.price = "none" }',
    'export const f = (p: { price: number; tags: string[] | null; note?: string }) => { p.price = 2 }',
    'export const f = (p: Record<string, string | number | string[]>) => { p.price = 2 }',
    'export const f = (tags: (string | number)[]) => { tags.push(1) }',
  ]
  for (const code of changes)
    expect((await reason(code)) ?? `not seen: ${code}`).toStartWith(
      `\`PLANS\` may be changed src/page.tsx, line ${code.includes('\n') ? 2 : 1}, `,
    )
  expect(await reason('export function f(p) { p.price = 1 }', 'src/old.js')).toContain(
    'src/old.js, line 1',
  )
}, 20_000)

test('a list that is `readonly` is none that other code changes', async () => {
  const fixed =
    "export const PAGES = [['/a', 'A'], ['/b', 'B']] as const\nexport const f = () => PAGES.length"
  const mutable = fixed.replace(' as const', '')
  const change =
    'export const f = (rows: string[][], row: string[]) => { rows.push(row); row.sort() }\nexport function mix<T>(all: T[]) { all[0] = all[1]! }'
  const stays = async (code: string) => [
    ...(
      await moduleIn({ 'src/app.ts': code, 'src/other.ts': change }, ['src/other.ts'])
    ).stays.keys(),
  ]
  expect(await stays(fixed)).toEqual([])
  expect(await stays(mutable)).toEqual(['PAGES', 'f'])
}, 20_000)

test('a constant that is a table or a tuple is told apart from other objects', async () => {
  const app = `export const TERMS: Record<string, string[]> = { a: ['b'] }
export const PAIR: [string, number] = ['a', 1]
export const f = (id: string) => (TERMS[id]?.length ?? 0) + PAIR.length`
  // Both are given to something, so that what others change may be them.
  const given = "import { PAIR, TERMS } from './app.ts'\nexport const all = () => [TERMS, PAIR]"
  const stays = async (code: string) => {
    const files = { 'src/other.ts': code, 'src/given.ts': given }
    return [...(await moduleIn({ 'src/app.ts': app, ...files }, Object.keys(files))).stays.keys()]
  }
  const others = `interface Runner { x: number; speed: number }
export const f = (r: Runner, by: Record<string, number>, texts: string[][], flags: [boolean, number]) => { r.x += 1; by.a = 2; texts.pop(); flags[0] = true }`
  expect(await stays(others)).toEqual([])
  expect(await stays('export const f = (all: { a?: string[] }) => { delete all.a }')).toEqual([
    'TERMS',
    'f',
  ])
  expect(
    await stays('export const f = (all: { [name: string]: string[] | null }) => { all.x = null }'),
  ).toEqual(['TERMS', 'f'])
  expect(await stays('export const f = (row: (string | number)[]) => { row.reverse() }')).toContain(
    'PAIR',
  )
}, 20_000)

test('what a function changes in an object that it has made reaches no constant', async () => {
  const code = `import type { Plan } from './app.ts'
export function f(plans: Plan[]) {
  const by: Record<string, Plan[]> = {}
  const texts: Record<string, string[]> = {}
  const sums = { price: 0, tags: [] as string[] }
  for (const plan of plans) {
    ;(by[plan.id] ??= []).push(plan)
    texts[plan.id] ??= []
    texts[plan.id]!.push(plan.id)
    sums.price += plan.price
    sums.tags.push(plan.id)
  }
  return { by, texts, sums }
}`
  expect(await reason(code)).toBeUndefined()
  expect(await reason(code.replace('sums.tags.push', 'plan.tags.push'))).toContain('line 11')
}, 20_000)

const ICONS = `export const PATHS = { up: 'M1', down: 'M2' }
export const NAMES = ['up', 'down']
export type Name = keyof typeof PATHS
export const path = (name: Name): string => PATHS[name] + NAMES.length`

/** Which constants stay JavaScript when the app has these files as well. */
async function changed(files: Record<string, string>): Promise<string[]> {
  const table =
    'export const f = (store: Record<string, string>, key: string, row: string[]) => { store[key] = "b"; row.sort() }'
  const all = { ...files, 'src/table.ts': table }
  const { stays } = await moduleIn({ 'src/app.ts': ICONS, ...all }, Object.keys(all))
  return ['PATHS', 'NAMES'].filter((name) => stays.has(name))
}

test('a constant that is only read is not what other code changes, whatever that looks like', async () => {
  const reads = `import { PATHS as all, NAMES, type Name } from './app.ts'
import { again } from './again.ts'
export function f(name: Name) {
  for (const one of NAMES) if (one in all) console.log(all[name], { all: 1 }.all)
  const PATHS = { up: '' }
  const own = [...NAMES, ...NAMES.map((n, i) => n + i), ...Object.keys(all), NAMES?.at(0)]
  return [own, { ...all }, PATHS, again.up, NAMES.includes(name), (all as Record<string, string>).up]
}`
  const again =
    "export { PATHS as again } from './app.ts'\nexport * from './app.ts'\nimport { NAMES } from './app.ts'\nexport { NAMES as names }"
  expect(await changed({})).toEqual([])
  expect(await changed({ 'src/page.ts': reads, 'src/again.ts': again })).toEqual([])
}, 20_000)

test('a constant that is given to something may be what other code changes', async () => {
  const both = ['PATHS', 'NAMES']
  const cases: [code: string, stays: string[], more?: Record<string, string>][] = [
    ["import { PATHS } from './app.ts'\nexport const f = () => use(PATHS)", ['PATHS']],
    ["import { PATHS } from './app.ts'\nexport const own = PATHS", ['PATHS']],
    ["import { PATHS } from './app.ts'\nexport const own = { PATHS }", ['PATHS']],
    ["import { NAMES } from './app.ts'\nexport const f = () => NAMES", ['NAMES']],
    ["import { NAMES } from './app.ts'\nexport const f = () => NAMES.map(use)", ['NAMES']],
    [
      "import { NAMES } from './app.ts'\nexport const f = () => NAMES.map((n, i, all) => use(all))",
      ['NAMES'],
    ],
    ["import { NAMES } from './app.ts'\nexport const f = () => NAMES.valueOf()", ['NAMES']],
    [
      "import { NAMES } from './app.ts'\nexport const f = (a?: string[]) => (a ?? NAMES)",
      ['NAMES'],
    ],
    ["import * as all from './app.ts'\nexport const f = () => use(all)", both],
    ["export const f = async () => use(await import('./app.ts'))", both],
    ['export const f = async (name: string) => use(await import(name))', both],
    [
      "import { again } from './again.ts'\nexport const f = () => use(again)",
      ['PATHS'],
      { 'src/again.ts': "export { PATHS as again } from './app.ts'" },
    ],
    [
      "import { NAMES } from './again.ts'\nexport const f = () => use(NAMES)",
      ['NAMES'],
      { 'src/again.ts': "export * from './app.ts'" },
    ],
    [
      "import { again } from './again.ts'\nexport const f = () => use(again)",
      ['PATHS'],
      { 'src/again.ts': "import { PATHS } from './app.ts'\nexport { PATHS as again }" },
    ],
  ]
  for (const [code, stays, more] of cases) {
    const text = `${code}\ndeclare function use(it: unknown): void`
    expect([code, await changed({ ...more, 'src/page.ts': text })]).toEqual([code, stays])
  }
  // What is in it is given away with each of its values.
  const inner =
    "import { PLANS } from './app.ts'\nexport const f = () => { const p = PLANS[0]!; p.price = 2 }"
  expect(await reason(inner)).toContain('line 2')
}, 60_000)

test('changes that cannot reach the constant do not matter', async () => {
  const code = `import { signal } from 'fyrqo'
import { type Plan, PLANS, plan } from './app.ts'
const count = signal(1)
export class Shop { price = 0; set(price: number) { this.price = price } }
export function f(text: string[], other: { cost: number }, numbers: number[], el: HTMLInputElement, by: Map<string, Plan>) {
  const own = PLANS.map((p) => ({ ...p, price: 2 }))
  own.push({ id: 'b', price: 2, tags: [] })
  const sorted = [...PLANS].sort((a, b) => a.price - b.price).reverse()
  const out: Plan[] = []
  for (const p of PLANS) out.push(p)
  other.cost = 1
  numbers.push(1)
  numbers[0] = 2
  count.value++
  el.value = 'x'
  by.set('a', { id: 'a', price: 1, tags: text })
  const page = signal<{ sort: string; push?: number } | null>(null)
  numbers.push(page.peek()?.sort.length ?? 0, page.peek()?.push ?? 0)
  new Uint8Array(3).fill(1)
  const bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(2))
  bytes.fill(0)
  const mixed = [...PLANS]
  ;[mixed[0], mixed[1]] = [mixed[1] as Plan, mixed[0] as Plan]
  const all = Object.assign({}, other, { price: 3 })
  return [own, sorted, out, all, plan('a')]
}`
  expect(await reason(code)).toBeUndefined()
}, 20_000)
