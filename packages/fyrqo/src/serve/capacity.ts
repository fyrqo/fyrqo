import { setImmediate } from 'node:timers'
import { CAPACITY_LATE, LOOP_TURN } from '#config/defaults'
import { errorJson } from '#config/http'

/** A request in the queue: hears whether it runs. */
type Waiting = (runs: boolean) => void

/**
 * Admission (RFC 0026): while the server's CPU share is above `1 - reserve`, a new request waits in a bounded
 * queue instead of starting; running ones go on. Below it nothing waits: `admit` is one comparison. The limit on
 * requests running follows the measured share, so it adapts to what each request costs.
 *
 * One thread answers, on one core, however many the machine has. When it is busy and its event loop is late, nobody has
 * an answer meanwhile, a health check neither. Then requests start one after the other, with a pause every few
 * milliseconds for the loop to see what else has come. A count can't do that: a page that only computes is done before
 * the next request is read, so one is running however many come.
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
  /** The server has stopped: nobody waits any more. */
  #closed = false
  readonly target: number
  readonly queue: number
  /** `server.limits.requests`; `Infinity` without. */
  readonly most: number

  constructor(reserve: number, queue: number, most = Number.POSITIVE_INFINITY) {
    this.target = 1 - reserve
    this.queue = queue
    this.most = most
    this.#limit = most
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
    if (this.#running < this.#limit && !this.#slow) {
      this.#running++
      return true
    }
    // The next one to start waits for no slot.
    const next = this.#slow && this.#running < this.#limit ? 1 : 0
    if (this.#closed || this.#waiting.size >= Math.max(this.queue, next)) return false
    // Not before: on some hosts asking for the signal makes it.
    const left = request?.signal
    if (left?.aborted) return false
    return new Promise<boolean>((resolve) => {
      const waiting: Waiting = (runs) => {
        left?.removeEventListener('abort', leave)
        resolve(runs)
      }
      const leave = (): void => {
        this.#waiting.delete(waiting)
        resolve(false)
      }
      this.#waiting.add(waiting)
      left?.addEventListener('abort', leave, { once: true })
      if (next) this.#wake()
    })
  }

  /** A request that `admit` let in has finished. */
  release(): void {
    this.#running--
    this.#wake()
  }

  /** The server has done what it could before its stop: who still waits is not let in any more. */
  close(): void {
    this.#closed = true
    for (const refused of this.#waiting) refused(false)
    this.#waiting.clear()
  }

  /** Sets the limit by hand (tests, or a host that measures elsewhere). */
  setLimit(limit: number): void {
    this.#limit = Math.min(this.most, Math.max(1, limit))
    this.#wake()
  }

  /**
   * One measurement: `share` is the part of its cores the server used since the last one (0 to 1). Above the
   * target, the limit becomes what was running scaled down to the target; below it, it grows back the same way,
   * and it goes when nothing waits. `thread` is the part of one core that the answering thread used, and `late` how
   * many milliseconds after its time the measurement came: a thread that is late starts requests one after the other,
   * whatever `thread` says. When it is late all the same, they are too much for it once they run, and half as many may.
   */
  adjust(share: number, thread = 0, late = 0): void {
    // Late says it by itself: beside other programs a thread that never rests has less than its core.
    const slow = late > CAPACITY_LATE
    const busy = slow || thread > this.target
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

  #wake(): void {
    if (this.#slow) this.#startSlowly()
    else while (this.#start());
  }

  /** Lets the oldest one in, if one waits and there is a slot. */
  #start(): boolean {
    if (this.#running >= this.#limit) return false
    const [next] = this.#waiting
    if (!next) return false
    this.#waiting.delete(next)
    this.#running++
    next(true)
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
}

/**
 * Measures the CPU share of the process and of its thread every `interval` milliseconds (`server.reserveInterval`) and
 * feeds them to `capacity`. Returns a stop function; the timer never keeps the process alive on its own.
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
    if (wall > 0)
      capacity.adjust(
        (now.process - last.process) / (wall * Math.max(clocks.cores, 0.01)),
        (now.thread - last.thread) / wall,
        wall / 1000 - interval,
      )
    last = now
  }, interval)
  // Node and Bun return an object with `unref`; Deno a number.
  const handle: unknown = timer
  const unref: unknown =
    typeof handle === 'object' && handle !== null ? Reflect.get(handle, 'unref') : undefined
  if (typeof unref === 'function') Reflect.apply(unref, handle, [])
  return () => clearInterval(timer)
}
