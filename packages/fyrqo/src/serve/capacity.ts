import { errorJson } from '#config/http'

/**
 * Admission (RFC 0026): while the server's CPU share is above `1 - reserve`, a new request waits in a bounded
 * queue instead of starting; running ones go on. Below it nothing waits: `admit` is one comparison. The limit on
 * requests running follows the measured share, so it adapts to what each request costs.
 */
export class Capacity {
  /** Requests that may run at once: `Infinity` while the share is below the target. */
  #limit = Number.POSITIVE_INFINITY
  #running = 0
  /** Requests waiting for a slot, oldest first; never more than `queue`. */
  #waiting: (() => void)[] = []
  readonly target: number
  readonly queue: number

  constructor(reserve: number, queue: number) {
    this.target = 1 - reserve
    this.queue = queue
  }

  get limit(): number {
    return this.#limit
  }
  get running(): number {
    return this.#running
  }
  get waiting(): number {
    return this.#waiting.length
  }

  /** `true`: run now. A promise: it waits for a slot. `false`: the queue is full, answer 503. */
  admit(): boolean | Promise<boolean> {
    if (this.#running < this.#limit) {
      this.#running++
      return true
    }
    if (this.#waiting.length >= this.queue) return false
    return new Promise<boolean>((resolve) => this.#waiting.push(() => resolve(true)))
  }

  /** A request that `admit` let in has finished. */
  release(): void {
    this.#running--
    this.#wake()
  }

  /** Sets the limit by hand (tests, or a host that measures elsewhere). */
  setLimit(limit: number): void {
    this.#limit = Math.max(1, limit)
    this.#wake()
  }

  /**
   * One measurement: `share` is the part of the CPU the server used since the last one (0 to 1). Above the
   * target, the limit becomes what was running scaled down to the target; below it, it grows back the same way,
   * and it goes when nothing waits.
   */
  adjust(share: number): void {
    if (share > this.target) {
      const base = Math.min(this.#limit, Math.max(1, this.#running))
      this.#limit = Math.max(1, Math.floor((base * this.target) / share))
    } else if (this.#limit !== Number.POSITIVE_INFINITY) {
      if (this.#waiting.length === 0) this.#limit = Number.POSITIVE_INFINITY
      else
        this.#limit = Math.max(
          this.#limit + 1,
          Math.ceil((this.#limit * this.target) / Math.max(share, 0.01)),
        )
    }
    this.#wake()
  }

  #wake(): void {
    while (this.#running < this.#limit) {
      const next = this.#waiting.shift()
      if (!next) return
      this.#running++
      next()
    }
  }
}

/** The 503 of a full queue, with `Retry-After: retryAfter` seconds (`server.retryAfter`). */
export function busy(retryAfter: number): Response {
  const refused = errorJson(503, 'Service Unavailable')
  refused.headers.set('retry-after', String(retryAfter))
  refused.headers.set('cache-control', 'no-store')
  return refused
}

/** How a host reads the CPU time its process has used, in microseconds (`process.cpuUsage`). */
export type CpuClock = () => number

/**
 * Measures the process's CPU share every `interval` milliseconds (`server.reserveInterval`) and feeds it to
 * `capacity`. `cores` is the part of the machine this process may use (all cores over the number of workers).
 * Returns a stop function; the timer never keeps the process alive on its own.
 */
export function watchCpu(
  capacity: Capacity,
  cpu: CpuClock,
  cores: number,
  interval: number,
): () => void {
  let lastCpu = cpu()
  let lastWall = performance.now()
  const timer = setInterval(() => {
    const nowCpu = cpu()
    const nowWall = performance.now()
    const wall = (nowWall - lastWall) * 1000
    if (wall > 0) capacity.adjust((nowCpu - lastCpu) / (wall * Math.max(cores, 0.01)))
    lastCpu = nowCpu
    lastWall = nowWall
  }, interval)
  // Node and Bun return an object with `unref`; Deno a number.
  const handle: unknown = timer
  const unref: unknown =
    typeof handle === 'object' && handle !== null ? Reflect.get(handle, 'unref') : undefined
  if (typeof unref === 'function') Reflect.apply(unref, handle, [])
  return () => clearInterval(timer)
}
