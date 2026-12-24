/**
 * Work that one request does and others wait for: a page's copy for the cache, `init`, the tables of the job queue, a
 * turn to write a session. The Rust side is `crates/fyrqo/src/platform/shared.rs`.
 *
 * A host may end a request, and its work with it, while others wait for that work. Workers do so half a minute after
 * its visitor left, or when it has used up its CPU time. The promise of that work then never settles, and the runtime
 * says so to each request that waits for it, with an error. So a request that waits finds out that the work is lost,
 * and does it itself.
 */

/** What another request's work gave when it was lost, or took too long. */
export const LOST: unique symbol = Symbol('lost')

type Outcome<T> = { value: T } | { error: unknown }

const given = <T>(outcome: Outcome<T>): T => {
  if ('error' in outcome) throw outcome.error
  return outcome.value
}

export class SharedRun<T> {
  /** Settles when the work has ended, well or not, and never rejects: for the host, which keeps it alive (`waitUntil`). */
  readonly done: Promise<Outcome<T>>
  readonly #until: number
  #state: 'runs' | 'worked' | 'over' = 'runs'

  /**
   * Begins `work` in the next microtask, so whoever made the run has put it where others find it. They wait for it
   * until it is `longest` milliseconds old at most.
   */
  constructor(work: () => Promise<T>, longest: number = Number.POSITIVE_INFINITY) {
    this.#until = performance.now() + longest
    this.done = Promise.resolve()
      .then(work)
      .then(
        (value) => {
          this.#state = 'worked'
          return { value }
        },
        (error: unknown) => {
          this.#state = 'over'
          return { error }
        },
      )
  }

  /** Whether nobody should wait for it: it failed, was lost, or takes too long. */
  get over(): boolean {
    return this.#state === 'over' || (this.#state === 'runs' && performance.now() >= this.#until)
  }

  /** What it gives, for the request that does the work: however long it takes. */
  async result(): Promise<T> {
    return given(await this.done)
  }

  /** What it gives, for another request; `LOST` when nobody will end it, or it takes too long. */
  async joined(): Promise<T | typeof LOST> {
    const outcome = await this.#within(this.#until - performance.now())
    return outcome === undefined || outcome === LOST ? LOST : given(outcome)
  }

  /** Settles when nobody works on it any more, for another request: well, whatever became of the work. */
  get ended(): Promise<unknown> {
    return this.done.catch(() => {})
  }

  /** Whether somebody still works on it, however long it takes. */
  async goesOn(): Promise<boolean> {
    // The runtime tells of work it ended in the same turn, before the timer.
    return this.#state === 'runs' && (await this.#within(0)) === undefined
  }

  /** How it ended, or `undefined` when it has not after `ms` milliseconds. */
  async #within(ms: number): Promise<Outcome<T> | typeof LOST | undefined> {
    // `done` never rejects by itself: this is the runtime, about work whose request it ended.
    const ended = this.done.catch((): typeof LOST => {
      this.#state = 'over'
      return LOST
    })
    if (ms === Number.POSITIVE_INFINITY) return ended
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((end) => {
      timer = setTimeout(end, Math.max(0, ms), undefined)
    })
    const outcome = await Promise.race([ended, late])
    clearTimeout(timer)
    return outcome
  }
}

/**
 * What the run that `running` finds gives, or the one that `begin` starts when there is none to wait for. `begin` puts
 * its run where `running` finds it. A run that is lost on the way is begun anew.
 */
export async function shared<T>(
  running: () => SharedRun<T> | undefined,
  begin: () => SharedRun<T>,
): Promise<T> {
  for (;;) {
    const run = running()
    if (!run || run.over) return begin().result()
    const made = await run.joined()
    if (made !== LOST) return made
  }
}
