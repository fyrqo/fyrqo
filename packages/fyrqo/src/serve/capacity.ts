import { setImmediate } from 'node:timers'
import { CAPACITY_LATE, CAPACITY_SLEEP, LOOP_TURN } from '#config/defaults'
import { errorJson } from '#config/http'

const NAP = Number(process.env.NAP ?? CAPACITY_SLEEP)
/** Puts the thread that calls it to sleep for some milliseconds. */
export type Sleep = (ms: number) => void

/** Nothing ever wakes this cell. */
const cell = new Int32Array(new SharedArrayBuffer(4))

/** Every host has this one, and it takes parts of a millisecond. */
export const sleepFor: Sleep = (ms) => {
  Atomics.wait(cell, 0, 0, ms)
}

/** A request in the queue. */
interface Waiting {
  request: Pick<Request, 'signal'> | undefined
  /** Hears whether it runs. */
  answer: (runs: boolean) => void
  /** Hears no more of its visitor, once somebody listens for one who leaves. */
  unwatch?: () => void
}

/**
 * Admission (RFC 0026): while the server's CPU share is above `1 - reserve`, a new request waits in a bounded
 * queue instead of starting; running ones go on. Below it nothing waits: `admit` is one comparison. The limit on
 * requests running follows the measured share, so it adapts to what each request costs.
 *
 * One thread answers, on one core, however many the machine has. When it is busy and its event loop is late, nobody has
 * an answer meanwhile, a health check neither. Then requests start one after the other, with a pause every few
 * milliseconds for the loop to see what else has come. A count can't do that: a page that only computes is done before
 * the next request is read, so one is running however many come. For the same reason a limit of one does not keep the
 * reserve with them: the server then rests for a moment every few milliseconds, as long as the measured share asks for.
 *
 * `server.limits.requests` is a limit on those running that always holds, beside the measured one (RFC 0045).
 */
export class Capacity {
  /** Requests that may run at once: `most` while the share is below the target. */
  #limit: number
  #running = 0
  /** Requests waiting for a slot or for their turn, oldest first; never more than `queue`. */
  readonly #waiting = new Set<Waiting>()
  /** The event loop was late: requests start one after the other, until none waits. */
  #slow = false
  /** Whether the next one is on its way, while `#slow`. */
  #starting = false
  /** When the loop has its next pause, while `#slow`. */
  #pause = 0
  /** The part of the time in which requests start: below 1, the server rests in between. */
  #work = 1
  /** It rests: who comes now waits until it goes on. */
  #resting = false
  /** Whether a look at those who still wait is on its way. */
  #watching = false
  /** When its last rest was over. */
  #rested = 0
  /** The server has stopped: nobody waits any more. */
  #closed = false
  readonly target: number
  readonly queue: number
  /** `server.limits.requests`; `Infinity` without. */
  readonly most: number
  readonly #sleep: Sleep | undefined

  /** `sleep`: how the host puts this thread to sleep, where that is better than a rest with a timer. */
  constructor(
    reserve: number,
    queue: number,
    most = Number.POSITIVE_INFINITY,
    sleep?: Sleep | undefined,
  ) {
    this.target = 1 - reserve
    this.queue = queue
    this.most = most
    this.#limit = most
    this.#sleep = sleep
  }

  get limit(): number {
    return this.#limit
  }
  get running(): number {
    return this.#running
  }
  get waiting(): number {
    return this.#waiting.size
  }

  /**
   * `true`: run now. A promise: it waits for a slot. `false`: the queue is full, answer 503. A visitor who leaves
   * while the request waits gives its place in the queue to another one.
   */
  admit(request?: Pick<Request, 'signal'>): boolean | Promise<boolean> {
    if (this.#work < 1 && !this.#resting) {
      if (this.#sleep && NAP > 0) this.#sleepInTime(this.#sleep)
      else this.#restInTime()
    }
    const free = this.#running < this.#limit
    // A rest is over in a moment, and refuses nobody: without a place in the queue it runs now.
    if (free && !this.#slow && (!this.#resting || this.#waiting.size >= this.queue)) {
      this.#running++
      return true
    }
    // The next one to start waits for no slot.
    const next = this.#slow && free ? 1 : 0
    if (this.#closed || this.#waiting.size >= Math.max(this.queue, next)) return false
    return new Promise<boolean>((answer) => {
      const waiting: Waiting = { request, answer }
      this.#waiting.add(waiting)
      this.#watchLater()
      if (next) this.#wake()
    })
  }

  /**
   * Listens for those who still wait after a turn. Most have had theirs by then, and on some hosts to ask for the signal
   * makes it, which takes longer than all else that the queue does for a request.
   */
  #watchLater(): void {
    if (this.#watching) return
    this.#watching = true
    setTimeout(() => {
      this.#watching = false
      for (const waiting of this.#waiting) this.#watch(waiting)
      if (this.#waiting.size > 0) this.#watchLater()
    }, LOOP_TURN)
  }

  /** Gives the place of a visitor who leaves to another one. */
  #watch(waiting: Waiting): void {
    const left = waiting.request?.signal
    if (!left || waiting.unwatch) return
    const leave = (): void => this.#tell(waiting, false)
    if (left.aborted) leave()
    else {
      left.addEventListener('abort', leave, { once: true })
      waiting.unwatch = () => left.removeEventListener('abort', leave)
    }
  }

  /** Takes a request out of the queue. */
  #tell(waiting: Waiting, runs: boolean): void {
    this.#waiting.delete(waiting)
    waiting.unwatch?.()
    waiting.answer(runs)
  }

  /** A request that `admit` let in has finished. */
  release(): void {
    this.#running--
    this.#wake()
  }

  /** The server has done what it could before its stop: who still waits is not let in any more. */
  close(): void {
    this.#closed = true
    for (const refused of this.#waiting) this.#tell(refused, false)
  }

  /** Sets the limit by hand (tests, or a host that measures elsewhere). */
  setLimit(limit: number): void {
    this.#limit = Math.min(this.most, Math.max(1, limit))
    this.#wake()
  }

  /**
   * One measurement: `share` is the part of its cores the server used since the last one (0 to 1), of all its workers
   * together where they tell each other. Above the target, the limit becomes what was running scaled down to the target; below it, it grows back the same way,
   * and it goes when nothing waits. `thread` is the part of one core that the answering thread used, and `late` how
   * many milliseconds after its time the measurement came: a thread that is late starts requests one after the other,
   * whatever `thread` says. When it is late all the same, they are too much for it once they run, and half as many may.
   */
  adjust(share: number, thread = 0, late = 0): void {
    // Late says it by itself: beside other programs a thread that never rests has less than its core.
    const slow = late > CAPACITY_LATE
    const busy = slow || thread > this.target
    // One at a time is still too much, or was: what is left to change is how long the server rests.
    if (share > this.target ? Math.min(this.#limit, this.#running) <= 1 : this.#work < 1)
      this.#work = Math.min(1, (this.#work * this.target) / Math.max(share, 0.01))
    if (share > this.target || (slow && this.#slow)) {
      const base = Math.min(this.#limit, Math.max(1, this.#running))
      const part = Math.min(this.target / share, slow ? 0.5 : 1)
      this.#limit = Math.max(1, Math.floor(base * part))
    } else if (this.#waiting.size === 0 && !busy) {
      this.#limit = this.most
      this.#slow = false
    } else if (this.#limit !== Number.POSITIVE_INFINITY && !busy) {
      // Only `most` keeps them waiting now, not the thread.
      if (this.#limit === this.most) this.#slow = false
      this.#limit = Math.min(
        this.most,
        Math.max(
          this.#limit + 1,
          Math.ceil((this.#limit * this.target) / Math.max(share, thread, 0.01)),
        ),
      )
    }
    if (slow) this.#slow = true
    this.#wake()
  }

  /**
   * Nobody starts for a moment, when requests have run for long enough: as long as the time since the last rest asks
   * for, because all who waited for its end run in a row. It begins once the loop has read what is there: with many
   * connections that takes longer than the rest itself. Few rests of half a `LOOP_TURN`, not many short ones: a runtime
   * that has nothing to do for a moment tidies up its memory, and the requests after it pay for that.
   */
  #restInTime(): void {
    const ran = performance.now() - this.#rested
    const part = (1 - this.#work) / this.#work
    if (ran * part < LOOP_TURN * Math.max(0.5, 1 - this.#work)) return
    this.#resting = true
    const over = (): void => {
      this.#resting = false
      this.#rested = performance.now()
      this.#wake()
    }
    // It may have run nothing for most of that time: never longer than a turn.
    setImmediate(() => setTimeout(over, Math.min(LOOP_TURN, ran * part)))
  }

  /**
   * The same with the whole thread asleep: its event loop has no moment without work in which the runtime would tidy up,
   * so the rests can be short, and nobody waits in the queue for the end of one. What it owes is counted by what the
   * system made of the last sleep.
   */
  #sleepInTime(sleep: Sleep): void {
    const from = performance.now()
    const part = (1 - this.#work) / this.#work
    const due = (from - this.#rested) * part
    if (due < NAP) return
    // It may have run nothing for most of that time.
    const ms = Math.min(due, 2 * NAP)
    sleep(ms)
    const now = performance.now()
    this.#rested = now + Math.max(0, now - from - ms) / part
  }

  #wake(): void {
    if (this.#slow) this.#startSlowly()
    else while (this.#start());
  }

  /** Lets the oldest one in, if one waits and there is a slot. */
  #start(): boolean {
    if (this.#resting || this.#running >= this.#limit) return false
    const [next] = this.#waiting
    if (!next) return false
    this.#running++
    this.#tell(next, true)
    return true
  }

  /** Lets in one after the other, `LOOP_TURN` milliseconds of them in a row, then the event loop has a pause. */
  #startSlowly(): void {
    if (this.#starting) return
    this.#starting = true
    const start = (): void => {
      this.#starting = false
      if (this.#start()) this.#startSlowly()
    }
    // What the last one computes comes before the next turn: only then the time tells whether another one fits.
    setImmediate(() => {
      if (performance.now() < this.#pause) start()
      // Not a turn only: Deno's loop needs several to take a connection and read from it.
      else
        setTimeout(() => {
          this.#pause = performance.now() + LOOP_TURN
          start()
        }, 1)
    })
  }
}

/** The 503 of a full queue, with `Retry-After: retryAfter` seconds (`server.retryAfter`). */
export function busy(retryAfter: number): Response {
  const refused = errorJson(503, 'Service Unavailable')
  refused.headers.set('retry-after', String(retryAfter))
  refused.headers.set('cache-control', 'no-store')
  return refused
}

/** The answer to a request whose client has left before anything ran for it: nobody reads it (499, as `server/disconnect.ts`). */
export const clientLeft = (): Response => new Response(null, { status: 499 })

/** How a host reads the CPU time its process or a thread of it has used, in microseconds. */
export type CpuClock = () => number

/** What a host measures its server with. */
export interface CpuClocks {
  /** The time of the whole process, with its helper threads (`process.cpuUsage`). */
  process: CpuClock
  /** The cores this process may use: the machine's, over the number of workers. */
  cores: number
  /** The time of the one thread that answers. */
  thread: CpuClock
  /** Where each worker is a process of its own: how many they are, and what all of them use. */
  workers?: { count: number; used: ShareSum } | undefined
}

/** Tells the other workers this one's share of its cores, and gives the sum of all; `undefined` when nobody answers. */
export type ShareSum = (share: number) => Promise<number | undefined>

/**
 * Measures the CPU share of the process and of its thread every `interval` milliseconds (`server.reserveInterval`) and
 * feeds them to `capacity`. The reserve is the machine's: a worker that has more to do than the others may use what they
 * leave, so the share is that of all of them. Returns a stop function; the timer never keeps the process alive on its own.
 */
export function watchCpu(capacity: Capacity, clocks: CpuClocks, interval: number): () => void {
  const read = () => ({
    wall: performance.now() * 1000,
    process: clocks.process(),
    thread: clocks.thread(),
  })
  let last = read()
  const timer = setInterval(() => {
    const now = read()
    const wall = now.wall - last.wall
    if (wall > 0) {
      const share = (now.process - last.process) / (wall * Math.max(clocks.cores, 0.01))
      const thread = (now.thread - last.thread) / wall
      const late = wall / 1000 - interval
      const { workers } = clocks
      const sum = workers?.used(share)
      // A thread that is late waits for no answer.
      if (!workers || !sum || late > CAPACITY_LATE) capacity.adjust(share, thread, late)
      else
        void sum.then((all) =>
          capacity.adjust(all === undefined ? share : all / workers.count, thread, late),
        )
    }
    last = now
  }, interval)
  // Node and Bun return an object with `unref`; Deno a number.
  const handle: unknown = timer
  const unref: unknown =
    typeof handle === 'object' && handle !== null ? Reflect.get(handle, 'unref') : undefined
  if (typeof unref === 'function') Reflect.apply(unref, handle, [])
  return () => clearInterval(timer)
}
