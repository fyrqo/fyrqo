/** Whether the JavaScript beside a Rust server has more to compute than one process can. */
import process from 'node:process'
import { BESIDE_BUSY_EVERY, BESIDE_BUSY_SHARE } from '#config/defaults-beside'

/**
 * Gives the function to run at each call. While there are calls, `tell` runs each time that this process has computed
 * for most of a moment. One that waits for a database or for other servers takes more calls as it is.
 */
export function busyWatch(tell: () => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  let called = false
  let since = 0
  let used = process.cpuUsage()
  const begin = (): void => {
    called = false
    since = performance.now()
    used = process.cpuUsage()
  }
  const look = (): void => {
    const { user, system } = process.cpuUsage(used)
    if ((user + system) / 1000 >= BESIDE_BUSY_SHARE * (performance.now() - since)) tell()
    if (!called) {
      clearInterval(timer)
      timer = undefined
    }
    begin()
  }
  return () => {
    called = true
    if (timer) return
    begin()
    called = true
    timer = setInterval(look, BESIDE_BUSY_EVERY)
  }
}
