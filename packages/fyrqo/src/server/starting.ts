import { START_RETRY_AFTER } from '#config/defaults'
import { errorJson } from '#config/http'
import { SharedRun, shared } from '#config/shared-run'
import type { Init } from './app-types.ts'
import { waitUntil } from './cache.ts'

/**
 * What the app runs before it answers: `init` in `src/hooks.ts`, or `onStart`. Servers call `run` as they start; hosts
 * that never do (Workers, functions) have it run by the first request.
 */
export class Starting {
  /** It has worked. */
  done = false
  readonly #start: Init
  readonly #failed: (error: unknown, first: boolean) => void
  #run: SharedRun<void> | undefined

  /**
   * `failed` hears of a run that failed from each request that waited for it; `first` is true for the one that began
   * it. It logs the error, or throws it for the host to show.
   */
  constructor(start: Init, failed: (error: unknown, first: boolean) => void) {
    this.#start = start
    this.#failed = failed
  }

  /** Runs it once, however long it takes. A run that failed or was lost is forgotten, so the next call tries again. */
  run(env: Record<string, unknown> = {}, begun?: (run: SharedRun<void>) => void): Promise<void> {
    return shared(
      () => this.#run,
      () => {
        const run = new SharedRun(async () => {
          await this.#start({ env })
          this.done = true
        })
        this.#run = run
        begun?.(run)
        return run
      },
    )
  }

  /** For a request that came before it was `done`: the 503 it gets when this run fails. */
  async refusal(env: Record<string, unknown>, platform: unknown): Promise<Response | undefined> {
    let first = false
    try {
      await this.run(env, (run) => {
        first = true
        // Others wait for it too: it goes on when its visitor leaves.
        waitUntil(platform, run.done)
      })
      return undefined
    } catch (e) {
      this.#failed(e, first)
      const refused = errorJson(503, 'Service Unavailable')
      refused.headers.set('retry-after', String(START_RETRY_AFTER))
      return refused
    }
  }
}
