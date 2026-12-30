/** The time of answers in a process for long calculations (RFC 0052). */
import { ASIDE_HOLD, ASIDE_LONG } from '#config/defaults-hosts'

/** Who runs in this process: all at once, but for a trial, which is alone. */
class Turns {
  running = 0
  /** Since the process began. */
  begun = 0
  #trials = 0
  #last: Promise<void> = Promise.resolve()
  #empty: () => void = () => {}

  /** Waits until no trial runs, and counts the request. */
  async begin(): Promise<void> {
    while (this.#trials > 0) await this.#last
    this.#enter()
  }

  /** Waits until nothing runs. Nothing else begins before the trial ends, or has had `ASIDE_HOLD` milliseconds. */
  async beginAlone(): Promise<() => void> {
    this.#trials++
    const before = this.#last
    let free = (): void => {}
    this.#last = new Promise((resolve) => {
      free = resolve
    })
    await before
    if (this.running > 0)
      await new Promise<void>((resolve) => {
        this.#empty = resolve
      })
    this.#enter()
    const release = (): void => {
      clearTimeout(late)
      if (!open) return
      open = false
      this.#trials--
      free()
    }
    let open = true
    const late = setTimeout(release, ASIDE_HOLD)
    return release
  }

  #enter(): void {
    this.running++
    this.begun++
  }

  end(): void {
    if (--this.running === 0) this.#empty()
  }
}

/** The time of each answer: what `clock` says, in microseconds. `busy`: more run than one. */
export class Timed {
  readonly #turns = new Turns()
  readonly #clock: () => number
  readonly #busy: () => void

  constructor(clock: () => number, busy: () => void) {
    this.#clock = clock
    this.#busy = busy
  }

  /**
   * Waits for its turn. `trial`: it runs alone. What it gives is called at the end, and says the milliseconds of processor
   * time: as much at most when that is little, and `undefined` when others had a part in it.
   */
  async begin(trial: boolean): Promise<() => number | undefined> {
    const turns = this.#turns
    const release = trial ? await turns.beginAlone() : await turns.begin()
    const alone = turns.running === 1
    const { begun } = turns
    if (!alone) this.#busy()
    const [from, since] = [this.#clock(), performance.now()]
    let over = false
    return () => {
      if (over) return undefined
      over = true
      // Deno's clock counts in steps of ten milliseconds.
      const took = Math.min((this.#clock() - from) / 1000, performance.now() - since)
      const own = alone && turns.begun === begun
      turns.end()
      release?.()
      return took >= ASIDE_LONG && !own ? undefined : took
    }
  }
}
