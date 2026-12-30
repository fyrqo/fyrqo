/** An app's own classes in a server in Duoryn. Their answers are compared in `e2e/duoryn-classes.test.ts`. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import type { ServerText } from '../../src/compiler/duoryn/server-text.ts'
import { typedApp } from '../cli/fixtures/app.ts'

const { root, remove } = typedApp()
afterAll(remove)

const CART = `export interface Row { name: string; price: number }
export class Cart {
  readonly #rows: Row[]
  constructor(rows: Row[], readonly rate = 1) { this.#rows = rows }
  static of(rows: Row[]) { return new Cart(rows) }
  get total() { return this.#rows.reduce((sum, row) => sum + row.price * this.rate, 0) }
  has(name: string) { return this.#rows.some((row) => row.name === name) }
  async names(sep: string) { return this.#rows.map((row) => row.name).join(sep) }
}
export class Counter { n = 0; add() { this.n++; return this.n } }
export class Sub extends Cart {}
export class Box<T> { constructor(readonly of: T) {} get() { return this.of } }
`
const ROUTES = {
  total: 'new Cart(rows).total',
  names: "await Cart.of(rows).names('-')",
  has: "new Cart(rows, 2).has('a')",
  whole: '{ cart: new Cart(rows) }',
  clone: 'structuredClone([new Cart(rows)]).length',
  spread: '({ ...new Cart(rows) }).rate',
  counts: 'new Counter().add()',
  sub: 'new Sub(rows).total',
  box: 'new Box(1).get()',
}
const at = (name: string): string => join(root, `src/routes/${name}/+server.ts`)
const reasons = new Map<string, string>()
let made: ServerText

beforeAll(async () => {
  const cart = join(root, 'src/cart.ts')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(cart, CART)
  const routes = Object.entries(ROUTES).map(
    ([name, value]) =>
      [
        at(name),
        `import { json } from 'fyrqo/server'
import { Box, Cart, Counter, type Row, Sub } from '../../cart.ts'
const rows: Row[] = [{ name: 'a', price: 2 }]
export const GET = async () => json(${value})
export const used = [Box, Cart, Counter, Sub]`,
      ] as const,
  )
  made = await duorynServer(root, new Map([[cart, CART], ...routes]), async () => [])
  for (const { message, reason } of made.stays)
    reasons.set(/routes\/(\w+)/.exec(message)?.[1] ?? message, reason)
}, 30_000)

test('constructors, methods, getters and what is static or private have a form', () => {
  expect([...reasons.keys()].sort()).toEqual(['box', 'clone', 'counts', 'spread', 'sub', 'whole'])
})

test('an object of a class is no object of a type', () => {
  for (const name of ['whole', 'clone'])
    expect(reasons.get(name)).toStartWith('Of an object of a class, Duoryn has the fields')
  expect(reasons.get('spread')).toStartWith('This is Cart, and an object is wanted')
})

test('a class that changes its objects, extends another or has type parameters stays JavaScript', () => {
  for (const name of ['counts', 'sub', 'box'])
    expect(reasons.get(name)).toContain('objects of a class')
})
