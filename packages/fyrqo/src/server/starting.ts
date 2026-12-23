import { START_RETRY_AFTER } from '#config/defaults'
import type { Init } from './app-types.ts'

/**
 * What the app runs before it answers: `init` in `src/hooks.ts`, or `onStart`. Servers call `run` as they start; hosts
 * that never do (Workers, functions) have it run by the first request.
 */
export class Starting {
  /** It has worked. */
  done = false
  readonly #start: Init
  readonly #failed: (error: unknown, first: boolean) => void
  #run: Promise<void> | undefined
  #told: Promise<void> | undefined

  /**
   * `failed` hears of a run that failed from each request that waited for it; `first` is true for one of them. It logs
   * the error, or throws it for the host to show.
   */
  constructor(start: Init, failed: (error: unknown, first: boolean) => void) {
    this.#start = start
    this.#failed = failed
  }

  /** Runs it once: later calls get the same promise. A run that failed is forgotten, so the next call tries again. */
  run(env: Record<string, unknown> = {}): Promise<void> {
    if (this.#run) return this.#run
    const run = (async () => {
      await this.#start({ env })
      this.done = true
    })()
    this.#run = run
    run.catch(() => {
      this.#run = undefined
    })
    return run
  }

  /** For a request that came before it was `done`: the 503 it gets when this run fails. */
  async refusal(env: Record<string, unknown>): Promise<Response | undefined> {
    const run = this.run(env)
    try {
      await run
      return undefined
    } catch (e) {
      const first = this.#told !== run
      this.#told = run
      this.#failed(e, first)
      return Response.json(
        { status: 503, message: 'Service Unavailable' },
        { status: 503, headers: { 'retry-after': String(START_RETRY_AFTER) } },
      )
    }
  }
}
