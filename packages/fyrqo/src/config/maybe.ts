/**
 * Steps that wait only when there is something to wait for. A request passes some twenty of them, and nearly all have
 * their value at once: an `async` function would make a promise for each, and hand the rest of the request to a later
 * turn. These go on where they are, and a promise is made only by what really waits.
 */

/** A value that is here, or the promise of one. */
export type Maybe<T> = T | Promise<T>

/** `next` with `value`: now when it is here. */
export function whenHere<T, R>(value: Maybe<T>, next: (value: T) => Maybe<R>): Maybe<R> {
  return value instanceof Promise ? value.then(next) : next(value)
}

/** What `run` gives. When it fails, now or later, what `failed` makes of the error. */
export function unlessFailed<T>(
  run: () => Maybe<T>,
  failed: (error: unknown) => Maybe<T>,
): Maybe<T> {
  try {
    const value = run()
    return value instanceof Promise ? value.catch(failed) : value
  } catch (e) {
    return failed(e)
  }
}

/** What `run` gives, and `over` once that is here or has failed: a `finally`. */
export function thenOver<T>(run: () => Maybe<T>, over: () => void): Maybe<T> {
  let value: Maybe<T>
  try {
    value = run()
  } catch (e) {
    over()
    throw e
  }
  if (value instanceof Promise) return value.finally(over)
  over()
  return value
}

/** `next` with what a function of the app gave, as `await` reads it: any thenable is waited for. */
export function given<T, R>(value: T, next: (value: Awaited<T>) => Maybe<R>): Maybe<R>
export function given(value: unknown, next: (value: unknown) => unknown): unknown {
  // As `isThenable` of `#core`: from there, or from here to there, a browser's bundle would grow.
  const held = (typeof value === 'object' && value !== null) || typeof value === 'function'
  const waits = held && 'then' in value && typeof value.then === 'function'
  return waits ? Promise.resolve(value).then(next) : next(value)
}

/** Does `step` with each of `list` in turn, until one gives something: that. */
export function firstOf<T, R>(
  list: readonly T[],
  step: (item: T) => Maybe<R | undefined>,
  from = 0,
): Maybe<R | undefined> {
  let at = from
  for (const item of from === 0 ? list : list.slice(from)) {
    const next = ++at
    const found = step(item)
    if (found instanceof Promise)
      return found.then((late) => (late === undefined ? firstOf(list, step, next) : late))
    if (found !== undefined) return found
  }
  return undefined
}
