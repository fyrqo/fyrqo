/**
 * A question about the app that many may ask at once: whether it is ready, how many jobs wait. It is asked once for all
 * of them, and nobody waits for its answer for long.
 */

/** One asking: its answer, how long it has been at work, and who waits for it. */
interface Asking<T> {
  since: number
  /** It took longer than it may: who comes now is not kept waiting. */
  late: boolean
  waiting: ((answer: { value: T } | undefined) => void)[]
  timer?: ReturnType<typeof setTimeout>
}

export class Check<T> {
  readonly #ask: () => Promise<T>
  readonly #limit: number
  readonly #lost: number
  readonly #changed: (failed: { error: unknown } | undefined) => void
  #asking: Asking<T> | undefined
  #fails = false
  #over = false

  /**
   * `limit`: milliseconds an answer may take. After `lost` of them, one that never came keeps nobody from asking anew:
   * a database that fails over can lose a statement for good. `changed` hears when the check begins to fail, and when
   * it works again.
   */
  constructor(
    ask: () => Promise<T>,
    limit: number,
    lost: number,
    changed: (failed: { error: unknown } | undefined) => void,
  ) {
    this.#ask = ask
    this.#limit = limit
    this.#lost = lost
    this.#changed = changed
  }

  /** The answer, or `undefined` when it failed, does not come in time, or `end` was called. */
  async answer(): Promise<{ value: T } | undefined> {
    if (this.#over) return undefined
    if (this.#asking && performance.now() - this.#asking.since >= this.#lost)
      this.#asking = undefined
    const asking = this.#asking ?? this.#begin()
    if (asking.late) return undefined
    return new Promise((resolve) => asking.waiting.push(resolve))
  }

  /** Nobody waits any more, and nothing is asked: the server stops. */
  end(): void {
    this.#over = true
    clearTimeout(this.#asking?.timer)
    if (this.#asking) this.#tell(this.#asking, undefined)
  }

  #begin(): Asking<T> {
    const asking: Asking<T> = { since: performance.now(), late: false, waiting: [] }
    this.#asking = asking
    asking.timer = setTimeout(() => {
      asking.late = true
      this.#failed(new Error(`no answer in ${this.#limit} ms`))
      this.#tell(asking, undefined)
    }, this.#limit)
    // In the next microtask, so that what it throws at once is a failure like the others.
    void Promise.resolve()
      .then(this.#ask)
      .then(
        (value) => {
          if (!asking.late) this.#works()
          return { value }
        },
        (error: unknown) => {
          if (!asking.late) this.#failed(error)
          return undefined
        },
      )
      .then((answer) => {
        clearTimeout(asking.timer)
        if (this.#asking === asking) this.#asking = undefined
        this.#tell(asking, answer)
      })
    return asking
  }

  #tell(asking: Asking<T>, answer: { value: T } | undefined): void {
    for (const resolve of asking.waiting.splice(0)) resolve(answer)
  }

  #failed(error: unknown): void {
    if (this.#fails || this.#over) return
    this.#fails = true
    this.#changed({ error })
  }

  #works(): void {
    if (!this.#fails || this.#over) return
    this.#fails = false
    this.#changed(undefined)
  }
}
