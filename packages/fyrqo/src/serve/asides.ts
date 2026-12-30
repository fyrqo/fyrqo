/** The main process's end of the processes that do long calculations (RFC 0052): which there are, and who hears of it. */
export class AsideProcesses<P> {
  readonly #most: number
  readonly #start: (number: number) => void
  readonly #tell: (paths: string[]) => void
  readonly #listening = new Map<P, string>()
  /** Those that have said that they end, and have not. */
  readonly #leaving = new Set<P>()
  /** Starting or listening. */
  #count = 0
  #started = 0

  /** At most `most` at once. `start` starts one, and `tell` tells all workers where they listen. */
  constructor(most: number, start: (number: number) => void, tell: (paths: string[]) => void) {
    this.#most = most
    this.#start = start
    this.#tell = tell
  }

  get paths(): string[] {
    return [...this.#listening.values()]
  }

  /** Somebody has work for one more. One at a time: what the last one takes over is known once it is there. */
  wanted(): void {
    if (this.#count >= this.#most || this.#count > this.#listening.size) return
    this.#count++
    this.#start(++this.#started)
  }

  listens(peer: P, path: string): void {
    this.#listening.set(peer, path)
    this.#tell(this.paths)
  }

  /** It takes nothing more. */
  leaves(peer: P): void {
    if (!this.#listening.delete(peer)) return
    this.#leaving.add(peer)
    this.#count--
    this.#tell(this.paths)
  }

  /** One has ended, whether it had said so or not. */
  ended(peer: P): void {
    if (this.#leaving.delete(peer)) return
    this.#count--
    if (this.#listening.delete(peer)) this.#tell(this.paths)
  }
}
