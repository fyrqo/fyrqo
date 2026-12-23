import { WRITE_TURN_TIMEOUT } from '#config/defaults'
import { SharedRun } from '#config/shared-run'

/** Who writes a key of a driver now. */
const turns = new WeakMap<object, Map<string, SharedRun<unknown>>>()

/**
 * Runs a read, a decision and a write of `key` once those that came before have ended theirs. Nobody waits for one
 * that takes longer than `WRITE_TURN_TIMEOUT`, or whose request the host has ended. Other keys don't wait.
 */
export async function keyedWrite<T>(
  driver: object,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  let writing = turns.get(driver)
  if (!writing) {
    writing = new Map()
    turns.set(driver, writing)
  }
  const now = writing
  for (let before = now.get(key); before && !before.over; before = now.get(key))
    // How it ended is its own request's to tell.
    await before.joined().catch(() => {})
  // Those whose requests the host ended, the oldest first.
  for (const [old, turn] of now) {
    if (!turn.over) break
    now.delete(old)
  }
  const mine: SharedRun<T> = new SharedRun(async () => {
    try {
      return await run()
    } finally {
      if (now.get(key) === mine) now.delete(key)
    }
  }, WRITE_TURN_TIMEOUT)
  now.set(key, mine)
  return mine.result()
}
