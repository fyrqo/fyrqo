/**
 * Turns at writing to a file. SQLite lets one connection write at a time. Its own wait for the others
 * (`busy_timeout`) stands still inside the call, and with it the whole process: a transaction of this process that
 * holds the lock could never go on and release it. So the stores of a process take turns here, and a lock that
 * another process holds is asked for again after a pause.
 */

import { SQLITE_BUSY_PAUSE, SQLITE_LOOP_TURN } from '#config/defaults'

/** Those who wait for their turn, in the order they came. Short work (a statement) goes before a transaction. */
interface Line {
  short: (() => void)[]
  long: (() => void)[]
}

/** What somebody has the turn at now: a file, or the connection of a temporary database. */
const lines = new Map<unknown, Line>()

/**
 * Waits for the turn at `what`. With `left` it gives up when that says that no milliseconds are left: `false`, without
 * a turn.
 */
export function enter(what: unknown, as: keyof Line, left?: () => number): Promise<boolean> {
  const line = lines.get(what)
  if (!line) {
    lines.set(what, { short: [], long: [] })
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const waiting = line[as]
    let timer: ReturnType<typeof setTimeout> | undefined
    const go = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const check = (): void => {
      const ms = left?.()
      if (ms === undefined) return
      if (ms > 0) {
        timer = setTimeout(check, ms)
        return
      }
      waiting.splice(waiting.indexOf(go), 1)
      resolve(false)
    }
    waiting.push(go)
    check()
  })
}

/** Ends the turn at `what`: the next one in line has it. */
export function leave(what: unknown): void {
  const line = lines.get(what)
  const next = line?.short.shift() ?? line?.long.shift()
  if (next) next()
  else lines.delete(what)
}

/** SQLITE_BUSY: the low byte of its extended codes, too. */
const BUSY = 5

/** SQLite's "database is locked": the code is `errno` on Bun, `errcode` on Node and Deno. */
export function isBusy(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false
  const code: unknown = Reflect.get(e, 'errno') ?? Reflect.get(e, 'errcode')
  return typeof code === 'number' ? (code & 0xff) === BUSY : /database is locked/.test(String(e))
}

export const pause = (ms: number): Promise<void> => new Promise((next) => setTimeout(next, ms))

/** Runs `f`. While another writer has the file, it tries again after a pause, as long as `left()` milliseconds are left. */
export async function patiently<T>(left: () => number, f: () => T): Promise<T> {
  for (let ms = 1; ; ms = Math.min(2 * ms, SQLITE_BUSY_PAUSE)) {
    try {
      return f()
    } catch (e) {
      if (!isBusy(e) || left() <= 0) throw e
    }
    await pause(ms)
  }
}

/** Calls `next` when the event loop has had a turn. Deno has the global since 2.4. */
const afterTurn = (next: () => void): unknown =>
  typeof setImmediate === 'function' ? setImmediate(next) : setTimeout(next)

/** When the first statement ran since the event loop had a turn; 0 when none did. */
let since = 0

/**
 * The answer `value` of a statement. A statement is done when it returns, so a loop that awaits one after the other
 * would keep the event loop, and all requests with it, until its end: from time to time the answer waits for a turn.
 */
export function inLoop<T>(value: T): T | Promise<T> {
  const now = performance.now()
  if (since === 0) {
    since = now
    afterTurn(() => {
      since = 0
    })
  }
  return now - since < SQLITE_LOOP_TURN
    ? value
    : new Promise((next) => afterTurn(() => next(value)))
}
