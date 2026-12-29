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
import {
  ARGUMENTS,
  CUTTING,
  OTHERS,
  POSITIONS,
  WHOLE,
} from '../packages/fyrqo/test/compiler/duoryn-positions.ts'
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
  expect([...module.stays.values()].map(({ message }) => message)).toEqual([])
  expect([...module.functions.keys()].sort()).toEqual(Object.keys(CALLS).sort())
  expect(outcomes.filter((o) => 'error' in o).length).toBeGreaterThan(8)
})

/** Whether two lists of numbers are the same but for the last digits. */
function isNear(one: object, other: object): boolean {
  const [a, b] = [one, other].map((outcome) =>
    'value' in outcome ? String(outcome.value).slice(1, -1).split(',') : [],
  )
  if (!a?.length || a.length !== b?.length) return false
  return a.every((text, i) => {
    const [x, y] = [Number(text), Number(b[i])]
    return text === b[i] || Math.abs(x - y) <= Math.abs(x) * 4 * Number.EPSILON
  })
}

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
  const far = differences.filter(
    ({ name, script, duoryn }) => !(name.startsWith('near') && isNear(script, duoryn)),
  )
  expect(far.map(({ name }) => name)).toEqual([])
  expect([...module.stays.keys()]).toEqual([])
  expect(outcomes.length).toBe(cases.length)
})

test.skipIf(!COMPILER)('positions, lengths, case and order of texts', async () => {
  const cases = [...CUTTING, ...WHOLE, ...OTHERS].map((name) => ({ name, calls: ARGUMENTS }))
  const { module, outcomes, differences, halves } = await compare('positions', POSITIONS, cases)
  expect(differences.slice(0, 5)).toEqual([])
  expect([...module.stays.values()].map(({ message }) => message)).toEqual([])
  expect(outcomes.length).toBe(cases.length * ARGUMENTS.length)
  // The JavaScript is asked just when its result has half of a character, and never by the others.
  const isHalf = (outcome: object): boolean =>
    'value' in outcome && /\\ud[89a-f]/.test(String(outcome.value))
  const calls = cases.flatMap(({ name }) => ARGUMENTS.map((args) => ({ name, args })))
  const cut = calls.filter(({ name }, i) => CUTTING.includes(name) && isHalf(outcomes[i] ?? {}))
  const left = halves.filter(({ name }) => CUTTING.includes(name))
  expect(cut.length).toBeGreaterThan(100)
  expect(left.map(({ name, args }) => ({ name, args }))).toEqual(cut)
  expect(halves.filter(({ name }) => WHOLE.includes(name))).toEqual([])
  for (const { args } of halves)
    expect(String(args[0]) + args[1]).toMatch(/\p{Extended_Pictographic}|[𐀀-\u{10ffff}]/u)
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
  const { module, outcomes, differences, halves } = await compare('random', source, cases)
  expect(differences).toEqual([])
  expect(module.functions.size).toBeGreaterThan(30)
  // Left to the JavaScript are a few alone.
  expect(halves.length).toBeLessThan(outcomes.length / 10)
})
