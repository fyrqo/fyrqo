import { INIT_RETRY_MAX } from '#config/defaults'

/**
 * The app's `init` (`src/hooks.ts`): run as the server starts, and again after each failure until it works. What it
 * needs may be a moment late (a database that starts, a service that limits connections), and an instance or a worker
 * that gave up would answer 503 until somebody restarted it.
 */
export class Init {
  state: 'starting' | 'ready' | 'failed'
  readonly #first: Promise<void>

  /** `pause`: milliseconds before the second try. `timer`: the server's, which it clears when it drains. */
  constructor(
    run: (() => unknown) | undefined,
    pause: number,
    timer: (ms: number, run: () => void) => unknown,
    ready: () => void,
  ) {
    this.state = run ? 'starting' : 'ready'
    const attempt = async (wait: number): Promise<void> => {
      try {
        await run?.()
      } catch (e) {
        this.state = 'failed'
        console.error(`[fyrqo] init failed, trying again in ${wait / 1000} s:`, e)
        const next = Math.max(wait, Math.min(2 * wait, INIT_RETRY_MAX))
        timer(wait, () => void attempt(next))
        return
      }
      this.state = 'ready'
      ready()
    }
    this.#first = Promise.resolve().then(() => attempt(Math.max(1, pause)))
  }

  /**
   * Whether the app may answer, for a request that found `state` not ready: one that comes during the first run waits
   * for its end; between the later tries nobody waits.
   */
  async ready(): Promise<boolean> {
    await this.#first
    return this.state === 'ready'
  }
}
