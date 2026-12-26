/**
 * What the compiler writes in Duoryn gives what the TypeScript gives. Without the compiler of Duoryn, whose portable
 * edition `FYRQO_DUORYN` names, all of it is skipped. `scripts/duoryn-parity.ts` compares as many random programs as one
 * likes.
 */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EDGE_NAMES, EDGES } from '../packages/fyrqo/test/compiler/duoryn-edges.ts'
import { CALLS, EXAMPLES } from '../packages/fyrqo/test/compiler/duoryn-examples.ts'
import { randomFile, randomOf } from '../packages/fyrqo/test/compiler/duoryn-random.ts'
import { COMPILER, compared } from '../packages/fyrqo/test/compiler/duoryn-run.ts'

const root = resolve(import.meta.dir, '../packages/fyrqo')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-duoryn-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const compare = (name: string, ...rest: [string, Parameters<typeof compared>[3]]) =>
  compared(root, join(folder, name), ...rest)

test.skipIf(!COMPILER)('functions as an app writes them', async () => {
  const cases = Object.entries(CALLS).map(([name, calls]) => ({ name, calls }))
  const { module, outcomes, differences } = await compare('examples', EXAMPLES, cases)
  expect(differences).toEqual([])
  expect([...module.stays.keys()]).toEqual([])
  expect([...module.functions.keys()].sort()).toEqual(Object.keys(CALLS).sort())
  expect(outcomes.filter((o) => 'error' in o).length).toBeGreaterThan(8)
})

test.skipIf(!COMPILER)('every operator and method, where languages differ', async () => {
  const random = randomOf(7)
  const numbers = Array.from(
    { length: 12 },
    () => (random() - 0.5) * 10 ** Math.floor(random() * 30 - 8),
  )
  const cases = [
    ...EDGE_NAMES.numbers.map((name) => ({ name, calls: [[numbers]] })),
    ...EDGE_NAMES.texts.map((name) => ({ name, calls: [[['a🎉b', ' \n']]] })),
  ]
  const { module, outcomes, differences } = await compare('edges', EDGES, cases)
  expect(differences.map(({ name }) => name)).toEqual([])
  expect([...module.stays.keys()]).toEqual([])
  expect(outcomes.length).toBe(cases.length)
})

test.skipIf(!COMPILER)('a sort by what is no number keeps every item', async () => {
  // JavaScript leaves the order to the engine then, so only what is in the list can be compared.
  const source = `const by = (n: number): number => (n / 3 === Math.floor(n / 3) ? 0 / 0 : n)
export const f = (xs: number[]) => {
  const all = [...xs].sort((a, b) => by(a) - by(b) || by(b * 2) - by(a * 2))
  return [...all].sort((a, b) => a - b)
}`
  const random = randomOf(11)
  const list = (length: number) => Array.from({ length }, () => Math.floor(random() * 40) - 20)
  const calls = [0, 1, 2, 3, 10, 33, 100, 1000, 5000].flatMap((n) => [[list(n)], [list(n)]])
  const { module, outcomes, differences } = await compare('sort', source, [{ name: 'f', calls }])
  expect(differences).toEqual([])
  expect(module.functions.size).toBe(1)
  expect(outcomes.filter((o) => 'value' in o).length).toBe(calls.length)
})

test.skipIf(!COMPILER)('random functions with random values', async () => {
  const { source, cases } = randomFile(20261226, 60, 10)
  const { module, differences } = await compare('random', source, cases)
  expect(differences).toEqual([])
  expect(module.functions.size).toBeGreaterThan(30)
})
