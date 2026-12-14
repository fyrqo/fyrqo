import { expect, test } from 'bun:test'
import { judge, MAX_SOAK_GROWTH } from './soak.ts'

const MB = 2 ** 20
/** 30 readings from `from` MB, `step` MB more each, with ±3 MB of noise. */
const round = (from: number, step: number): number[] =>
  Array.from({ length: 30 }, (_, i) => (from + step * i + ((i * 5) % 7) - 3) * MB)

test('memory that stays level settles in one round', () => {
  const v = judge([round(60, 0)])
  expect(v.settled).toBe(true)
  expect(v.rounds.length).toBe(1)
})

test('a first round over the limit is not a leak when the second does not climb as much again', () => {
  // Arenas filling while the machine is busy: up 30 MB, then level.
  const first = judge([round(60, 1.5)])
  expect(first.settled).toBe(false)
  const v = judge([round(60, 1.5), round(104, 0)])
  expect(v.settled).toBe(true)
  expect(v.grew).toBeLessThan(MAX_SOAK_GROWTH)
})

test('a leak climbs in the second round too, and fails', () => {
  const v = judge([round(60, 1.5), round(104, 1.5)])
  expect(v.settled).toBe(false)
  expect(v.grew).toBeGreaterThanOrEqual(MAX_SOAK_GROWTH)
})
