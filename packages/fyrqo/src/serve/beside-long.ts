/**
 * Long calculations in the JavaScript beside a Rust server (RFC 0052): a process answers all of its calls with one thread,
 * so one that calculates for long holds up the others. The process says which calls may have done that, and the server
 * sends them to processes apart, which say how long they take.
 */
import { ASIDE_ANSWERS, ASIDE_LATE, ASIDE_LONG } from '#config/defaults-hosts'
import type { Timed } from './timed.ts'

/** What the first byte of a frame of no call says of the names in it. The numbers are those of `beside/long.rs`. */
export const SAID = { HELD: 1, LONG: 2, QUICK: 3 } as const

/** Hears of each call, by its number and the name of its function. */
export interface Watch {
  began(call: number, id: string): void
  ended(call: number, id: string): void
}

type Say = (what: number, ids: Iterable<string>) => void

/** What a process knows of a function: how many of its calls are at work, and whether one ended since the last look. */
interface Seen {
  open: number
  ended: boolean
}

/** Finds the calls that hold up the others. */
export class Holding implements Watch {
  readonly #say: Say
  /** By the names that the build gave them. */
  readonly #seen = new Map<string, Seen>()

  constructor(say: Say) {
    this.#say = say
  }

  began(_call: number, id: string): void {
    const seen = this.#seen.get(id)
    if (seen) seen.open++
    else this.#seen.set(id, { open: 1, ended: false })
  }

  ended(_call: number, id: string): void {
    const seen = this.#seen.get(id)
    if (!seen) return
    seen.open--
    seen.ended = true
  }

  /** The event loop was so many milliseconds late: any of these may be the reason. */
  readonly looked = (late: number): void => {
    const there: string[] = []
    for (const [id, seen] of this.#seen) {
      if (seen.open > 0 || seen.ended) there.push(id)
      seen.ended = false
    }
    if (late > ASIDE_LATE && there.length > 0) this.#say(SAID.HELD, there)
  }
}

/** A call in a process apart. */
interface Running {
  trial: boolean
  /** Its function; `undefined` while nobody has read it, and for a frame that belongs to no call. */
  id: string | undefined
  done: () => number | undefined
}

/** Runs the calls of a process apart: each in its turn, and a trial alone, so that its time is its own. */
export class CallsApart implements Watch {
  readonly #times: Timed
  readonly #run: (call: number, payload: Buffer) => void
  readonly #say: Say
  /** The frames of those that wait for their turn. */
  readonly #waiting = new Map<number, Buffer[]>()
  readonly #running = new Map<number, Running>()
  /** How many of the last answers in a row were quick. */
  readonly #quick = new Map<string, number>()

  /** `run` takes each frame once it is the turn of its call. */
  constructor(times: Timed, run: (call: number, payload: Buffer) => void, say: Say) {
    this.#times = times
    this.#run = run
    this.#say = say
  }

  /** `trial`: nobody knows yet how long its function takes. */
  take(call: number, payload: Buffer, trial: boolean): void {
    const waiting = this.#waiting.get(call)
    if (waiting) waiting.push(payload)
    else if (this.#running.has(call)) this.#run(call, payload)
    else {
      this.#waiting.set(call, [payload])
      void this.#begin(call, trial)
    }
  }

  async #begin(call: number, trial: boolean): Promise<void> {
    const running: Running = { trial, id: undefined, done: await this.#times.begin(trial) }
    const frames = this.#waiting.get(call) ?? []
    this.#waiting.delete(call)
    this.#running.set(call, running)
    for (const payload of frames) this.#run(call, payload)
    // The last frame of a call that has ended begins none.
    if (running.id !== undefined || this.#running.get(call) !== running) return
    this.#running.delete(call)
    running.done()
  }

  began(call: number, id: string): void {
    const running = this.#running.get(call)
    if (running) running.id = id
  }

  ended(call: number, id: string): void {
    const running = this.#running.get(call)
    if (!running) return
    this.#running.delete(call)
    const took = running.done()
    // A trial without a time has waited for longer than it may: a long wait is no long calculation.
    const known = running.trial ? (took ?? 0) : took
    if (known === undefined) return
    const quick = (this.#quick.get(id) ?? 0) + 1
    if (known >= ASIDE_LONG) {
      this.#quick.set(id, 0)
      if (running.trial) this.#say(SAID.LONG, [id])
    } else if (!running.trial && quick < ASIDE_ANSWERS) this.#quick.set(id, quick)
    else {
      this.#quick.delete(id)
      this.#say(SAID.QUICK, [id])
    }
  }
}
