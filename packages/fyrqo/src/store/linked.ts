/**
 * `linked(source, compute)` (RFC 0016): a value the app can write that starts again from `compute` whenever
 * `source` changes. The selected item resets when the list's filter changes; until then, a selection sticks.
 */
import { computed, type ReadonlySignal, signal, untrack } from '#core'
import type { Writable } from './update.ts'

/** A `linked` value: read and written like a signal. */
export interface Linked<T> extends Writable<T>, ReadonlySignal<T> {
  value: T
  /** Sets the value from the current one. */
  update(fn: (value: T) => T): void
}

/** What `compute` is given besides the source's value: the source and value before it changed. */
export interface Previous<S, T> {
  readonly source: S
  readonly value: T
}

/**
 * A writable value that is `compute(source)` again each time `source` changes, and what was written in between.
 *   const selected = linked(() => visible.value, (items, prev) => items.find((i) => i.id === prev?.value.id) ?? items[0])
 */
export function linked<S, T>(
  source: () => S,
  compute: (source: S, previous: Previous<S, T> | undefined) => T,
): Linked<T> {
  const written = signal<{ at: object; value: T } | undefined>(undefined)
  const since = (b: Previous<S, T>): T => {
    const w = written.value
    return (w?.at === b ? w : b).value
  }
  // A new object each time the source changes: a value written is kept only while it is this one's. Its function takes
  // the one before, so on the server every request sees the same steps of an `app` store's value.
  const base = computed((before: Previous<S, T> | undefined): Previous<S, T> => {
    const s = source()
    // Only the source is followed: what `compute` reads is not.
    const next = () => compute(s, before && { ...before, value: since(before) })
    return { source: s, value: untrack(next) }
  })
  const read = computed(() => since(base.value))
  return {
    get value() {
      return read.value
    },
    set value(value: T) {
      written.value = { at: base.peek(), value }
    },
    peek: () => read.peek(),
    update(fn) {
      this.value = fn(read.peek())
    },
  }
}
