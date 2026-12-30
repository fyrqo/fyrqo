import { setImmediate } from 'node:timers'
import { CAPACITY_LATE, CAPACITY_TURN, LOOP_TURN, SERVER_QUEUE } from '#config/defaults'
import { errorJson } from '#config/http'

/** A request in the queue. */
interface Waiting {
  request: Pick<Request, 'signal'> | undefined
  /** When it came. */
  since: number
  /** Hears whether it runs. */
  answer: (runs: boolean) => void
  /** Hears no more of its visitor, once somebody listens for one who leaves. */
  unwatch?: () => void
}

/**
 * Admission (RFC 0026): while the machine is busier than `1 - reserve`, a new request waits in a bounded queue instead
 * of starting, `patience` milliseconds at most; running ones go on. Below it nothing waits: `admit` is a comparison or
 * two. The limit on requests running follows the measured share, so it adapts to what each request costs.
 *
 * One thread answers, on one core, however many the machine has. When it is busy and its event loop is late, nobody has
 * an answer meanwhile, a health check neither. Then requests start one after the other, with a pause every few
 * milliseconds for the loop to see what else has come. A count can't do that: a page that only computes is done before
 * the next request is read, so one is running however many come. For the same reason a limit of one does not keep the
 * reserve with them: new ones then wait for a moment every few milliseconds, as long as the measured share asks for.
 * The thread goes on meanwhile with what runs.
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
  /** How many start in a row, while `#slow`, and when the last one that has ended did. */
  #batch = 1
  #ended = 0
  /** Requests that ended since the last measurement. */
  #done = 0
  /** Requests that started since the last measurement, and when that was. */
  #started = 0
  #measured = performance.now()
  /** The part of the time in which requests start: below 1, new ones wait in between. */
  #work = 1
  /** Since when they start. */
  #open = 0
  /** Whether new ones wait until a moment is over. */
  #shut = false
  /** Requests that may run at once by the memory in use, and how much that was. */
  #fits = Number.POSITIVE_INFINITY
  /** The most of the memory that was in use since it passed the target. */
  #fullest = 0
  /** Whether a look at those who still wait is on its way. */
  #watching = false
  /** The server has stopped: nobody waits any more. */
  #closed = false
  readonly target: number
  /** Requests that may wait at once. */
  #room: number
  readonly #grows: boolean
  /** `server.limits.requests`; `Infinity` without. */
  readonly most: number
  /** How long (ms) one waits at most. */
  readonly patience: number

  /** Without a `queue`, as many may wait as have their turn within `patience`, and at least `SERVER_QUEUE`. */
  constructor(
    reserve: number,
    queue?: number,
    most = Number.POSITIVE_INFINITY,
    patience = Number.POSITIVE_INFINITY,
  ) {
    this.target = 1 - reserve
    this.#room = queue ?? SERVER_QUEUE
    this.#grows = queue === undefined
    this.most = most
    this.#limit = most
    this.patience = patience
  }

  get limit(): number {
    return Math.min(this.#limit, this.#fits)
  }
  /** Whether new requests may have to wait. */
  get holds(): boolean {
    return this.#work < 1 || this.#slow || this.limit < this.most
  }
  /** Requests that may wait at once. */
  get queue(): number {
    return this.#room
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
    const free = !(this.#work < 1 && this.#pauses()) && this.#running < this.limit
    if (free && !this.#slow) {
      this.#running++
      this.#started++
      return true
    }
    // The next one to start waits for no slot.
    const next = this.#slow && free ? 1 : 0
    if (this.#closed || this.#waiting.size >= Math.max(this.#room, next)) return false
    return new Promise<boolean>((answer) => {
      const waiting: Waiting = { request, since: performance.now(), answer }
      this.#waiting.add(waiting)
      this.#watchLater()
      if (next) this.#wake()
    })
  }

  /**
   * Listens for those who still wait after a turn, and refuses who has waited for too long. Most have had theirs by then, and on some hosts to ask for the signal
   * makes it, which takes longer than all else that the queue does for a request.
   */
  #watchLater(): void {
    if (this.#watching) return
    this.#watching = true
    setTimeout(() => {
      this.#watching = false
      const first = performance.now() - this.patience
      for (const waiting of this.#waiting)
        if (waiting.since < first) this.#tell(waiting, false)
        else this.#watch(waiting)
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
    this.#done++
    if (this.#slow) this.#ended = performance.now()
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
   * What requests cost shows once they end: a look may fall into a moment in which all of them wait for their data.
   */
  adjust(share: number, thread = 0, late = 0): void {
    this.#measure()
    // Late says it by itself: beside other programs a thread that never rests has less than its core.
    const slow = late > CAPACITY_LATE
    const busy = slow || thread > this.target
    // Quick ones never run beside each other, so no limit holds them: what changes is how long new ones wait.
    const alone = Math.min(this.#limit, this.#running) <= 1
    if (share > this.target ? alone : this.#work < 1)
      this.#work = Math.min(1, (this.#work * this.target) / Math.max(share, 0.01))
    if (share > this.target && alone && !slow) {
      // None runs while others wait: a limit from before holds up quick ones.
      if (this.#running === 0) this.#limit = Math.min(this.most, 2 * this.#limit)
    } else if (share > this.target || (slow && this.#slow)) {
      const base = Math.min(this.#limit, Math.max(1, this.#running))
      const part = Math.min(this.target / share, slow ? 0.5 : 1)
      this.#limit = Math.max(1, Math.floor(base * part))
    } else if (this.#waiting.size === 0 && !busy && this.#done >= this.#running) {
      this.#limit = this.most
      this.#slow = false
    } else if (this.#limit !== Number.POSITIVE_INFINITY && !busy) {
      // Only `most` keeps them waiting now, not the thread.
      if (this.#limit === this.most) this.#slow = false
      const more = Math.max(this.#done, Math.ceil(this.#limit / 4))
      const fits = Math.ceil((this.#limit * this.target) / Math.max(share, thread, 0.01))
      this.#limit = Math.min(
        this.most,
        Math.max(this.#limit + 1, Math.min(fits, this.#limit + more)),
      )
    }
    this.#done = 0
    if (slow) this.#slow = true
    this.#wake()
  }

  /**
   * One look at the memory: `used` is the part of it in use. Above the target fewer may run than do, the fewer the less
   * is left. While it is not fuller than it was before, they are not what fills it, and more may run again, until half of the reserve is gone.
   */
  memory(used: number): void {
    const { target } = this
    if (used < target) {
      this.#fits = Number.POSITIVE_INFINITY
      this.#fullest = 0
    } else if (used > this.#fullest) {
      this.#fullest = used
      const left = Math.max(0, 1 - used) / (1 - target)
      this.#fits = Math.max(1, Math.round(Math.min(this.#fits, this.#running) * left))
    } else if (used < (1 + target) / 2) this.#fits += 1 + Math.floor(this.#fits / 10)
    this.#wake()
  }

  /**
   * By how many have started lately: so many have their turn before their time is over. One slow moment tells little of
   * that, and would refuse those whose turn comes: the room goes down over the time that one waits.
   */
  #measure(): void {
    const now = performance.now()
    const time = Math.max(1, now - this.#measured)
    const fits = (this.#started / time) * this.patience
    const before = this.#room * Math.max(0, 1 - time / this.patience)
    if (this.#grows) this.#room = Math.max(SERVER_QUEUE, Math.floor(Math.max(fits, before)))
    this.#started = 0
    this.#measured = now
  }

  /**
   * Whether new ones wait now: after `CAPACITY_TURN` milliseconds with its part of work, for as long as the share asks
   * for. Requests that computed for longer than that are followed by a longer pause.
   */
  #pauses(): boolean {
    if (this.#shut) return true
    const now = performance.now()
    const open = now - this.#open
    if (open < CAPACITY_TURN * this.#work) return false
    this.#shut = true
    // It may have run nothing for most of that time.
    const pause = Math.min((open * (1 - this.#work)) / this.#work, CAPACITY_TURN)
    setTimeout(() => {
      this.#shut = false
      this.#open = performance.now()
      this.#wake()
    }, pause)
    return true
  }

  #wake(): void {
    if (this.#slow) this.#startSlowly()
    else while (this.#start());
  }

  /** Lets the oldest one in, if one waits and there is a slot. */
  #start(): boolean {
    if (this.#shut || this.#running >= this.limit) return false
    const [next] = this.#waiting
    if (!next) return false
    this.#running++
    this.#started++
    this.#tell(next, true)
    return true
  }

  /**
   * Lets in a few in a row, `LOOP_TURN` milliseconds of them, then the event loop has a pause. It begins with one, and
   * more follow by how long the last ones took: a turn of the loop looks at all connections, which can take longer than
   * many quick requests.
   */
  #startSlowly(): void {
    if (this.#starting) return
    this.#starting = true
    const start = (): void => {
      this.#starting = false
      const [from, running] = [performance.now(), this.#running]
      let started = 0
      while (started < this.#batch && this.#start()) started++
      if (started === 0) return
      this.#starting = true
      // What they compute comes before the next turn: only then the time tells whether more fit.
      setImmediate(() => {
        this.#starting = false
        const took = (this.#running > running ? performance.now() : this.#ended) - from
        // So many would have taken half of a turn, and at most four times as many as now.
        const fit = Math.min(
          4 * started,
          Math.floor((started * LOOP_TURN) / 2 / Math.max(took, 0.01)),
        )
        if (took > LOOP_TURN / 2 || started === this.#batch) this.#batch = Math.max(1, fit)
        this.#startSlowly()
      })
    }
    // What came before has its turn first.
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
