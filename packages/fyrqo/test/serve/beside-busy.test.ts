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
