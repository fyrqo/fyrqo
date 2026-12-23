/** What a store in memory keeps of values that have expired. */
import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { memoryKv } from '../../src/data/index.ts'
import { growth, MAX_GROWTH } from '../core/leak.ts'

afterEach(() => {
  setSystemTime()
})

test('a key that has expired leaves the memory, also when nobody reads it again', async () => {
  const kv = memoryKv()
  let visitors = 0
  // One visitor a second, each counted for a minute.
  const grown = await growth(() => {
    setSystemTime(Date.now() + 1000)
    return kv.increment?.(`visitor:${visitors++}`, { ttl: 60 })
  })
  expect(visitors).toBeGreaterThan(10_000)
  expect(grown).toBeLessThan(MAX_GROWTH)
})
