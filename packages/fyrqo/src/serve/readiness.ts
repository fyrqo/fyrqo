import { READY_LOST } from '#config/defaults'
import { Check } from './check.ts'

const answer = (status: string): Response =>
  Response.json(
    { status },
    { status: status === 'ready' ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )

/** The readiness check: how far the server is, then `ready` in `src/hooks.ts` when the app has one (RFC 0045). */
export class Readiness {
  readonly #status: () => string
  readonly #ready: Check<unknown> | undefined

  /** `status` is `ready` once nothing of the server's own is missing; `ready` gets `timeout` milliseconds. */
  constructor(
    status: () => string,
    ready: (() => Promise<unknown>) | undefined,
    timeout: number,
    log: (what: string, error: unknown) => void,
  ) {
    this.#status = status
    const limit = Math.max(1, timeout)
    this.#ready =
      ready &&
      new Check(ready, limit, limit * READY_LOST, (failed) => {
        if (failed) log('not ready: `ready` in src/hooks.ts failed', failed.error)
        else console.warn('[fyrqo] ready again: `ready` in src/hooks.ts works')
      })
  }

  /** At once, unless the app has a `ready`. */
  answer(): Response | Promise<Response> {
    const status = this.#status()
    if (!this.#ready || status !== 'ready') return answer(status)
    // Again after the check: a stop may have begun meanwhile.
    return this.#ready.answer().then((works) => {
      const now = this.#status()
      return answer(now === 'ready' && !works ? 'check failed' : now)
    })
  }

  /** The server stops: nobody waits for `ready` any more. */
  end(): void {
    this.#ready?.end()
  }
}
