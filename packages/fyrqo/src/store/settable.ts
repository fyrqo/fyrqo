import type { ReadonlySignal } from '#core'

/** A value that is read from one place and written through a function. All of them share their getter. */
export class Settable<T> {
  readonly peek: () => T
  constructor(
    private readonly read: ReadonlySignal<T>,
    private readonly set: (value: T) => void,
  ) {
    this.peek = () => read.peek()
  }
  get value(): T {
    return this.read.value
  }
  set value(value: T) {
    this.set(value)
  }
  update(fn: (value: T) => T): void {
    this.set(fn(this.peek()))
  }
}
