/** When a request is over, and what ends with it. */
import type { Scope } from '#core'
import { endEffects, hasEffects } from '#core/reactive'
import { bodies } from '#router/codecs'
import { promisesOf } from './promises.ts'

/** Whether nothing of the answer is still to come: its status has no body, or the body is made at once. */
const isWhole = (response: Response): boolean =>
  bodies.has(response) ||
  /^(?:204|205|3\d\d)$/.test(`${response.status}`) ||
  /^application\/(?:problem\+)?json(?:$|;)/.test(response.headers.get('content-type') ?? '')

/**
 * Ends the effects of the request's stores: a signal of an `app` store that they read would keep them, and run them at
 * every write. Not before its page has streamed and its deferred work is done, which may use what they do. Any other
 * body may be a stream of the app's own, and nobody knows when that ends: such an answer keeps them. Without a
 * `response` the request failed.
 */
export function endRequest(
  data: Scope['data'],
  response: Response | undefined,
  deferred: readonly Promise<unknown>[] = [],
): void {
  if (!hasEffects(data)) return
  const end = async (): Promise<void> => {
    // One may defer more.
    for (const task of deferred) await Promise.allSettled([task])
    endEffects(data)
  }
  const page = promisesOf({ data })
  if (page) page.whenComplete(end)
  else if (!response || isWhole(response)) void end()
}
