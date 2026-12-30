import { expect, test } from 'bun:test'
import { BESIDE_BUSY_EVERY } from '#config/defaults-beside'
import { busyWatch } from '#serve/beside-busy'

const compute = (ms: number): void => {
  const until = performance.now() + ms
  while (performance.now() < until);
}

test('a process that computes the whole time says so, and one that waits does not', async () => {
  let told = 0
  const called = busyWatch(() => told++)
  called()
  await Bun.sleep(BESIDE_BUSY_EVERY * 1.5)
  expect(told).toBe(0)
  for (let i = 0; i < 6; i++) {
    called()
    compute(BESIDE_BUSY_EVERY / 2)
    await Bun.sleep(0)
  }
  expect(told).toBeGreaterThan(0)
  // Without calls it looks no more, whatever else this process does.
  await Bun.sleep(BESIDE_BUSY_EVERY * 2.5)
  told = 0
  for (let i = 0; i < 4; i++) {
    compute(BESIDE_BUSY_EVERY / 2)
    await Bun.sleep(0)
  }
  expect(told).toBe(0)
})

test('a process whose calls come one after the other hears that it is late', async () => {
  const late: number[] = []
  const called = busyWatch(
    () => {},
    (ms) => late.push(ms),
  )
  const end = performance.now() + BESIDE_BUSY_EVERY * 8
  // Almost as long as the time between two looks: in an even beat none of them would come too late.
  while (performance.now() < end) {
    called()
    compute(BESIDE_BUSY_EVERY - 10)
    await Bun.sleep(1)
  }
  expect(late.filter((ms) => ms > 25).length).toBeGreaterThan(1)
})
