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
export const odd = (n: number) => n ** 2 === 1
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
export const e = () => all.rate
export const f = () => join('a', 'b')
export const g = () => plain
export const h = () => String(Kind.One)
export const i = () => wrong
export const ok = () => rate`,
    'src/data.json': '{"a":1}',
    'src/plain.js': 'export const plain = 1',
    'src/kinds.ts': 'export enum Kind { One }',
    'src/broken.ts': 'export const wrong = (',
    'src/rates.ts': RATES,
    'tsconfig.json':
      '{"compilerOptions":{"module":"preserve","allowJs":true,"allowImportingTsExtensions":true,"noEmit":true}}',
  })
  expect([...module.functions.keys()]).toEqual(['ok'])
  expect(why(module)).toMatchObject({
    a: '9: `odd` (src/rates.ts, line 4) stays JavaScript, so what uses it does too: Duoryn has no `**` for numbers with decimals: write `n * n`, or `Math.sqrt(n)`.',
    b: '10: `a` (line 9) stays JavaScript, so what uses it does too: in `odd` (src/rates.ts, line 4), Duoryn has no `**` for numbers with decimals: write `n * n`, or `Math.sqrt(n)`.',
    c: '11: A program in Duoryn has no variables outside of its functions.',
    d: '12: `./data.json` is no TypeScript file: write what you use of it as a constant.',
    e: '13: Import the names that you use of `./rates.ts`.',
    f: '14: This comes from `node:path`, which is no TypeScript file of the app: the compiler has no code of it.',
    g: '15: `./plain.js` is no TypeScript file: write what you use of it as a constant.',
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
  ]
  for (const code of changes)
    expect((await reason(code)) ?? `not seen: ${code}`).toStartWith(
      `\`PLANS\` may be changed src/page.tsx, line ${code.includes('\n') ? 2 : 1}, `,
    )
  expect(await reason('export function f(p) { p.price = 1 }', 'src/old.js')).toContain(
    'src/old.js, line 1',
  )
}, 20_000)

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
  const all = Object.assign({}, other, { price: 3 })
  return [own, sorted, out, all, plan('a')]
}`
  expect(await reason(code)).toBeUndefined()
}, 20_000)
