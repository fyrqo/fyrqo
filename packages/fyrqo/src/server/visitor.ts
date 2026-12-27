/** Answers that are one visitor's: what no cache, nor the service worker of `pwa`, may show to the next one. */
import { CACHE_GUARDED, CACHE_PAGE } from '#config/defaults'
import { SESSION_KEY } from '#config/keys'
import { currentScope } from '#core'
import { bodies } from '#router/codecs'
import { defaulted, editHeaders } from './responses.ts'
import type { LoadedSession } from './session.ts'
import { isUpgrade } from './upgrade.ts'

/** The requests that a guard decides about. */
export const guarded = new WeakSet<Request>()

/**
 * Whether a guard may know who asks. It often goes by what nobody sees it read (a library for sign-ins is given
 * `ctx.request.headers`), so the cookies or the credentials a request has are enough: what they open is not for everybody.
 */
const known = (request: Request): boolean =>
  guarded.has(request) && (request.headers.has('cookie') || request.headers.has('authorization'))

/**
 * What a page says to caches when the app does not. While it still renders, something may ask for the session after the
 * headers are gone: such a page is the visitor's as soon as they have one.
 */
export function pageCache(response: Response): string {
  const session: unknown = currentScope()?.data.get(SESSION_KEY)
  const known: unknown = Reflect.get(Object(session), 'known')
  return known && !bodies.has(response) ? CACHE_GUARDED : CACHE_PAGE
}

/**
 * `response` as `private` when it is the visitor's own: made from the session they came with or from a cookie they sent
 * (`fromCookie`), one that gives them a cookie, or one behind a guard that may know them. What the app says of caches
 * stays; no `Cache-Control`, or the bare `no-cache` that pages have, does not say who may keep the answer.
 */
export function ownAnswer(
  request: Request,
  response: Response,
  session: LoadedSession | undefined,
  fromCookie: boolean,
): Response {
  // (An endpoint of an app without codecs can hand on plain data, which has none.)
  const headers: Headers | undefined = response.headers
  if (!headers || (request.method !== 'GET' && request.method !== 'HEAD')) return response
  // Nobody's own: that is asked first, as it is so for most, and of headers it needs one.
  if (!fromCookie && !session?.known?.used && !known(request) && !headers.has('set-cookie'))
    return response
  const said = headers.get('cache-control')
  if (said === null ? headers.has('location') || isUpgrade(response) : said !== CACHE_PAGE)
    return response
  const own = editHeaders(response, (h) =>
    h.set('cache-control', said === null ? 'private' : CACHE_GUARDED),
  )
  // A `headers` rule of the config may replace it, as it may set the header where there is none.
  if (said === null) defaulted.set(own, new Set([...(defaulted.get(own) ?? []), 'cache-control']))
  return own
}
