import { JOBS_QUEUE_PATIENCE } from '#config/defaults-jobs'

/** Waits until `work` has ended, and for `ms` at most. */
export async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise((end) => {
    timer = setTimeout(end, ms)
  })
  await Promise.race([work, late])
  clearTimeout(timer)
}

/**
 * What a runner asks its queue. One that takes its time to answer does not keep the others from being asked, and the
 * runner knows whether the queue answers at all.
 */
export class Questions {
  /** Whether the queue answers nothing: every question has failed for `poll` ms, and at least two of them. */
  away = false
  /** What the queue is asked at the moment. */
  private asked = new Map<string, Promise<void>>()
  /** What was asked again meanwhile. */
  private left = new Set<string>()
  /** The questions it fails, and how. Each message is said once: a database that is down fails every look. */
  private failing = new Map<string, string>()
  /** When it answered last, and since when it has only failed. */
  private answeredAt = Date.now()
  private failingSince: number | undefined
  private poll: number
  private ended: (askedAgain: boolean) => void

  /** `ended` hears of the end of each question, and whether somebody has asked it again since. */
  constructor(poll: number, ended: (askedAgain: boolean) => void) {
    this.poll = poll
    this.ended = ended
  }

  /** Asks one question, unless the queue has not answered it yet, and waits a moment for the answer. */
  async ask(question: string, asking: () => Promise<void>): Promise<void> {
    if (this.asked.has(question)) {
      this.left.add(question)
      return
    }
    const askedAt = Date.now()
    const answer = asking()
      .then(
        () => this.answered(question),
        (e) => this.failed(question, askedAt, e),
      )
      .finally(() => {
        this.asked.delete(question)
        this.ended(this.left.delete(question))
      })
    this.asked.set(question, answer)
    await atMost(JOBS_QUEUE_PATIENCE, answer)
  }

  /** Whether the last answer to `question` was a failure. */
  fails(question: string): boolean {
    return this.failing.has(question)
  }

  /** Whether `question` waits for its answer, or for another try after a failure. */
  open(question: string): boolean {
    return this.asked.has(question) || this.fails(question)
  }

  /** The answers that are still to come. */
  pending(): Promise<void>[] {
    return [...this.asked.values()]
  }

  private answered(question: string): void {
    this.failing.delete(question)
    this.answeredAt = Date.now()
    this.failingSince = undefined
    this.away = false
  }

  private failed(question: string, askedAt: number, e: unknown): void {
    const message = String(e)
    if (![...this.failing.values()].includes(message))
      console.error('[fyrqo] jobs: the queue failed:', e)
    this.failing.set(question, message)
    this.failingSince ??= Math.max(askedAt, this.answeredAt)
    this.away = Date.now() - this.failingSince >= this.poll
  }
}
