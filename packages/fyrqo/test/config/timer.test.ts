import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test'
import { startTimer } from '#config/timer'

const LONGEST = 2 ** 31 - 1
const DAY = 86_400_000
const passes = (days: number): void => {
  for (let i = 0; i < days; i++) jest.advanceTimersByTime(DAY)
}

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

test('a wait of thirty days ends after thirty days, and asks the host for no wait it does not know', () => {
  const asked = spyOn(globalThis, 'setTimeout')
  let runs = 0
  startTimer(30 * DAY, () => void runs++)
  passes(29)
  jest.advanceTimersByTime(DAY - 1)
  expect(runs).toBe(0)
  jest.advanceTimersByTime(1)
  expect(runs).toBe(1)
  passes(60)
  expect(runs).toBe(1)
  expect(asked.mock.calls.map(([, ms]) => ms)).toEqual([LONGEST, 30 * DAY - LONGEST])
  asked.mockRestore()
})

test('a wait without an end never ends, and any wait can be cancelled', () => {
  let runs = 0
  const stop = [Number.POSITIVE_INFINITY, 40 * DAY, 5].map((ms) =>
    startTimer(ms, () => void runs++),
  )
  jest.advanceTimersByTime(4)
  stop[2]?.()
  passes(26)
  // The second is in its second step by now.
  stop[1]?.()
  passes(100)
  expect(runs).toBe(0)
  stop[0]?.()
})

test('a server’s timer does not keep the process running', () => {
  jest.useRealTimers()
  const kept = (alive: boolean) => {
    const made = spyOn(globalThis, 'setTimeout')
    const stop = startTimer(DAY, () => {}, alive)
    const timer = made.mock.results[0]?.value
    made.mockRestore()
    const refs: boolean = Object(timer).hasRef()
    stop()
    return refs
  }
  expect([kept(true), kept(false)]).toEqual([true, false])
})
