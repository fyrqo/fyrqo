/** Whether the JavaScript beside a Rust server has more to compute than one process can. */
import process from 'node:process'
import { BESIDE_BUSY_EVERY, BESIDE_BUSY_SHARE } from '#config/defaults-beside'
import { unevenBeat } from './beat.ts'

/**
 * Gives the function to run at each call. While there are calls, `tell` runs each time that this process has computed
 * for most of a moment. One that waits for a database or for other servers takes more calls as it is. `looked` hears how
 * many milliseconds each look was late.
 */
export function busyWatch(tell: () => void, looked?: (late: number) => void): () => void {
  const beat = unevenBeat()
  let timer: ReturnType<typeof setTimeout> | undefined
  let called = false
  let asked = 0
  let since = 0
  let used = process.cpuUsage()
  const begin = (): void => {
    called = false
    since = performance.now()
    used = process.cpuUsage()
    asked = beat(BESIDE_BUSY_EVERY)
    timer = setTimeout(look, asked)
  }
  const look = (): void => {
    const { user, system } = process.cpuUsage(used)
    const passed = performance.now() - since
    if ((user + system) / 1000 >= BESIDE_BUSY_SHARE * passed) tell()
    looked?.(passed - asked)
    timer = undefined
    if (called) begin()
  }
  return () => {
    if (!timer) begin()
    called = true
  }
}
