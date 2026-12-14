import { duration as parse } from '#config/duration'

/** Milliseconds in `'90s'`, `'15m'`, `'1h'`, `'2d'`, `'250ms'` or a number of milliseconds. */
export function duration(value: number | string): number {
  return parse(value, '[fyrqo/test]')
}

const RealDate = Date
let offset = 0
let installed = false

const realNow = RealDate.now.bind(RealDate)

function install(): void {
  if (installed) return
  installed = true
  // `new Date()` and `Date.now()` read the moved time; `new Date(value)` and the rest are the real Date's.
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length > 0 ? args : [realNow() + offset], newTarget),
    get: (target, key, receiver) =>
      key === 'now' ? () => realNow() + offset : Reflect.get(target, key, receiver),
  })
}

/** Milliseconds `clock` has moved the time by: the Rust server under test is told it (`loadApp`). */
export const clockOffset = (): number => offset

/**
 * The time code under test sees (`Date.now()`, `new Date()`): move it to test expiry, `maxAge`, `staleTime` and
 * windows without waiting. Timers are not affected.
 */
export const clock = {
  /** Moves time forward. */
  advance(by: number | string): void {
    install()
    offset += duration(by)
  },
  /** Sets the current time. */
  set(to: Date | number | string): void {
    install()
    offset = new RealDate(to).getTime() - realNow()
  },
  /** Back to the real time. */
  restore(): void {
    offset = 0
    if (installed) globalThis.Date = RealDate
    installed = false
  },
}
