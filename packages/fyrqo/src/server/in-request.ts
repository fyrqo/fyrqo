/** A request's scope: what everything that works for it shares. */

import { END_KEY, SESSION_KEY, STORES_KEY, URL_KEY, WAIT_UNTIL_KEY } from '#config/keys'
import { waitUntil } from './cache.ts'
import { endRequest } from './request-end.ts'
import { withCookie } from './responses.ts'
import { runInRequest } from './runtime.ts'
import type { LoadedSession } from './session.ts'

/**
 * Runs a request's answer in its scope: one instance of each store for its hooks, guards, loaders, actions,
 * endpoints and renders (made here, so a render's copy of the scope shares it), the session's part only when there
 * is one. Waits for the deferred work past `app.deferMaxTasks`, then writes the session.
 */
export async function inRequest(
  url: URL,
  platform: unknown,
  loaded: LoadedSession | undefined,
  waitFor: readonly Promise<unknown>[],
  answer: () => Promise<Response>,
  deferred: readonly Promise<unknown>[],
): Promise<Response> {
  const data = new Map<unknown, unknown>()
  data.set(URL_KEY, url)
  data.set(STORES_KEY, new Map())
  data.set(WAIT_UNTIL_KEY, (task: Promise<unknown>) => waitUntil(platform, task))
  const ends = loaded ? new Set<() => void>() : undefined
  if (loaded) {
    // The loaded session, not the session: a `session` store reads it, so that a request without one makes none.
    data.set(SESSION_KEY, loaded)
    data.set(END_KEY, ends)
  }
  const response = await runInRequest({ data }, answer)
  endRequest(data, response, deferred)
  if (waitFor.length > 0) await Promise.allSettled(waitFor)
  if (!loaded || !ends) return response
  // Before the session is written: `session`-scoped stores save into it.
  for (const end of ends) end()
  const committing = loaded.commit()
  const cookie = committing instanceof Promise ? await committing : committing
  return cookie ? withCookie(response, cookie) : response
}
