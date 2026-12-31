/** HTTP responses and header handling shared by endpoints, pages and error boundaries. */
import { CLEAR_PAGES_AHEAD, LANG, REDIRECT_STATUS, VIEWPORT } from '#config/defaults'
import { NAV_HEADER } from '#config/defaults-navigation'
import { applyHeaderRules } from '#config/headers'
import { noneMatch, varyWith } from '#config/http'
import { sameBody } from '#config/made'
import { HttpError } from '#router/answers'
import { bodies, buffered } from '#router/codecs'
import type * as Spec from '#spec'
import { lifecycleOf, type Operation } from './contract.ts'
import { listen } from './promises.ts'
import { escapeHtml } from './runtime.ts'
import { isUpgrade } from './upgrade.ts'

export { HttpError } from '#router/answers'

/** Creates an `HttpError` to throw or return. `status`: 200 to 599; any other is answered with a 500. */
export function error(status: number, message = 'Error'): HttpError {
  return new HttpError(status, message)
}

/** Creates a 404 `HttpError` to throw or return: renders the nearest `+404` page. */
export function notFound(message = 'Not found'): HttpError {
  return new HttpError(404, message)
}

/**
 * Returns a loader value that streams: the page is sent without waiting for it, and
 * `<Await value={data.x}>` inside a `<Suspense>` (or with a fallback) renders it when it arrives.
 * It may fail at any time: the page shows the error, or `handleError` hears it when the page does not.
 */
export function defer<T>(promise: PromiseLike<T>): Promise<T> {
  const value = Promise.resolve(promise)
  listen(value)
  return value
}

/**
 * Resolves with `value` after `ms` milliseconds. Portable: the Rust build uses the host's
 * timers, so demos and retries behave the same on both runtimes.
 */
export function sleep<T = undefined>(ms: number, value?: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value as T), ms))
}

/**
 * One function, two implementations: `ts` runs on the TS runtime (it may use npm packages),
 * `rust` names a `#[fyrqo::export]` function the Rust build calls instead.
 * `export const hash = runtime({ ts: (s: string) => bcrypt(s), rust: 'server::hash' })`
 */
export function runtime<F extends (...args: never[]) => unknown>(impls: {
  ts: F
  rust: string
}): F {
  return impls.ts
}

/**
 * Creates a redirect `Response` to throw or return: from a loader, action, guard, hook or endpoint. Characters outside
 * ASCII in `location` are escaped, as in every URL.
 */
export function redirect(
  location: string,
  status: 301 | 302 | 303 | 307 | 308 = REDIRECT_STATUS,
): Response {
  const escaped = location.replace(/[\u0080-\u{10ffff}]/gu, encodeURIComponent)
  return new Response(null, { status, headers: { location: escaped } })
}

/**
 * `T` as whoever reads its JSON finds it: a `Date` is a string there, a `Map` or a `Set` an empty object, `undefined` in
 * a list `null`. Seven levels down a type stays as it is, since one that holds itself (`type Json = … | Json[]`) would
 * never end.
 */
type FromJson<T, Depth extends 0[] = []> = unknown extends T
  ? T
  : Depth['length'] extends 7
    ? T
    : T extends { toJSON(key?: never): infer J }
      ? JsonOf<J, Depth>
      : JsonOf<T, Depth>
type JsonOf<T, Depth extends 0[]> = unknown extends T
  ? T
  : T extends string | number | boolean | null | undefined
    ? T
    : T extends bigint
      ? never
      : T extends symbol | ((...args: never[]) => unknown)
        ? undefined
        : T extends ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
          ? Record<never, never>
          : T extends readonly unknown[]
            ? number extends T['length']
              ? Listed<FromJson<T[number], [...Depth, 0]>>[]
              : { [K in keyof T]: Listed<FromJson<T[K], [...Depth, 0]>> }
            : { [K in keyof T]: FromJson<T[K], [...Depth, 0]> }
/** What an object leaves out, a list has as `null`: its other values would move up. */
type Listed<T> = T extends undefined ? null : T

/**
 * A `Response` that remembers the type of its JSON body, as the client reads it, for the typed API client
 * (`createClient().get('/api/users/[id]')` reads it from the endpoint's return type). Types only.
 */
export interface TypedResponse<T> extends Response {
  readonly '~data'?: () => FromJson<T>
}

const JSON_ANSWER: ResponseInit = Object.freeze({
  headers: Object.freeze({ 'content-type': 'application/json; charset=utf-8' }),
})

/** Creates a JSON `Response`; its body's type reaches the typed API client. */
export function json<T>(data: T, init?: ResponseInit): TypedResponse<T> {
  if (!init) return buffered(JSON.stringify(data), JSON_ANSWER)
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8')
  // Buffered: GET endpoints get an ETag and 304s too.
  return buffered(JSON.stringify(data), { ...init, headers })
}

/** `headers`: what the app set for this request. They stay as they are: another answer may take this one's place. */
export function htmlResponse(html: string, status: number, headers: Headers): Response {
  const response = buffered(html, { status, headers })
  response.headers.set('content-type', 'text/html; charset=utf-8')
  return response
}

/** Headers the framework set as defaults on a response, which `headers` rules may replace. */
export const defaulted = new WeakMap<Response, Set<string>>()

/** In `defaulted`: an answer with the session's cookie, or for the client router. No rule lets a cache keep it. */
const PERSONAL: Set<string> = new Set()

/** Nobody but the visitor keeps the answer: a CDN would follow the fields of its own (RFC 9213) before `Cache-Control`. */
function keptByNobody(headers: Headers): void {
  headers.set('cache-control', 'private, no-store')
  for (const name of [...headers.keys()])
    if (name.endsWith('cdn-cache-control') || name === 'surrogate-control') headers.delete(name)
}

/** `to` in place of `from`: the headers that were defaults on `from` are on `to` too. */
function sameDefaults(from: Response, to: Response): Response {
  const own = defaulted.get(from)
  if (own) defaulted.set(to, own)
  return to
}

/** `to` in place of `from`, with the same body: its ETag and the header rules find what they would on `from`. */
export function inPlaceOf(from: Response, to: Response): Response {
  const body = bodies.get(from)
  if (body !== undefined) bodies.set(to, body)
  sameBody(from, to)
  return sameDefaults(from, to)
}

/**
 * The config's `headers` and `security` rules (see @fyrqo/config/headers), on a response: those for the request's path,
 * and for the path of the version that answered it (`versioned`).
 */
export function withHeaderRules(
  request: Request,
  response: Response,
  rules: readonly Spec.HeaderRule[],
  nonce?: { value: string; apply: (headers: Headers, nonce: string) => void },
  path = new URL(request.url).pathname,
  versioned?: string,
): Response {
  const own = defaulted.get(response)
  const apply = (headers: Headers): void => {
    applyHeaderRules(headers, versioned === undefined ? path : [path, versioned], rules, own)
    if (own === PERSONAL) keptByNobody(headers)
    if (nonce) nonce.apply(headers, nonce.value)
  }
  try {
    apply(response.headers)
    return response
  } catch {
    // Headers of a `fetch` response or `Response.redirect` cannot change: copy them (not an upgrade's).
    if (isUpgrade(response)) return response
    const copy = new Response(response.body, response)
    apply(copy.headers)
    return copy
  }
}

/** ETag + 304 for pages when `app.etag` is on (`tag`), and no body for HEAD, whatever the runtime does with it. */
export function finish(
  request: Request,
  response: Response,
  tag: ((body: string | Uint8Array) => string) | undefined,
): Response {
  const method = request.method
  if (method !== 'HEAD' && (!tag || method !== 'GET')) return response
  const body = bodies.get(response)
  if (
    tag &&
    body !== undefined &&
    response.status === 200 &&
    !response.headers.has('etag') &&
    !response.headers.get('cache-control')?.includes('no-store')
  ) {
    const value = tag(body)
    response.headers.set('etag', value)
    if (noneMatch(request.headers.get('if-none-match'), value)) {
      const headers = new Headers(response.headers)
      headers.delete('content-length')
      return sameDefaults(response, new Response(null, { status: 304, headers }))
    }
  }
  if (method === 'HEAD' && response.body) {
    void response.body.cancel().catch(() => {})
    return sameDefaults(response, new Response(null, response))
  }
  return response
}

/**
 * `response` with the `cache` of its route's rules, which keeps it out of shared caches: that holds for an error as well,
 * whoever threw it. What the app itself says stays, and a `headers` rule of the config may still replace it.
 */
export function keptByRule(response: Response, cache: string): Response {
  const said = response.headers.get('cache-control')
  const own = defaulted.get(response)
  if (isUpgrade(response) || (said !== null && !(said === 'private' && own?.has('cache-control'))))
    return response
  const out = editHeaders(response, (h) => h.set('cache-control', cache))
  defaulted.set(out, new Set([...(own ?? []), 'cache-control']))
  return out
}

/** `response` with the session's `Set-Cookie`: for this visitor alone, whatever the app says of caches. */
export function withCookie(response: Response, cookie: string): Response {
  const out = editHeaders(response, (headers) => {
    keptByNobody(headers)
    headers.append('set-cookie', cookie)
  })
  defaulted.set(out, PERSONAL)
  return out
}

/** The page of an error in an app without one of its own. */
export const plainErrorPage = (status: number, message: string): string =>
  `<!doctype html><html lang="${LANG}"><head><meta charset="utf-8"><meta name="viewport" content="${VIEWPORT}"><title>${status}</title></head><body><h1>${status}</h1><p>${escapeHtml(message)}</p></body></html>`

export const plainError = (status: number, message: string, headers = new Headers()): Response =>
  htmlResponse(plainErrorPage(status, message), status, headers)

/** Adds `field` to the response's `Vary` unless it's there (or `*`). */
export function varyOn(response: Response, field: string): Response {
  const vary = varyWith(response.headers.get('vary'), field)
  if (vary === null) return response
  return editHeaders(response, (h) => h.set('vary', vary))
}

/** `edit` applied to the response's headers, or to a copy's when they are immutable (a fetched response). */
export function editHeaders(response: Response, edit: (headers: Headers) => void): Response {
  try {
    edit(response.headers)
    return response
  } catch {
    if (isUpgrade(response)) return response
    const out = inPlaceOf(response, new Response(response.body, response))
    edit(out.headers)
    return out
  }
}

/**
 * An address from a header with its characters outside ASCII escaped, as `redirect()` escapes them. What another server
 * wrote as UTF-8 comes as one character for each byte: those bytes are escaped as they are.
 */
export function asciiAddress(address: string): string {
  if (!/[\u0080-\u00ff]/.test(address)) return address
  let text = address
  try {
    const bytes = Uint8Array.from(address, (ch) => ch.charCodeAt(0))
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    // Characters that the app wrote: `/café`.
  }
  return text.replace(/[\u0080-\u{10ffff}]/gu, encodeURIComponent)
}

/** `response` with a `Location` that every client reads alike, whoever wrote it. */
export function withAddress(response: Response): Response {
  const location = response.headers.get('location')
  const ascii = location && asciiAddress(location)
  if (!ascii || ascii === location) return response
  return editHeaders(response, (headers) => headers.set('location', ascii))
}

/**
 * An endpoint's answer, whatever gave it (the handler, a hook, a guard, an error): its operation's `Deprecation`
 * and `Sunset` where it set none, and `Vary` on the version header when `api.version` picks endpoints by it.
 * `operation` is `null` for a page's answer, which gets neither.
 */
export function endpointAnswer(
  response: Response,
  operation: Operation | undefined | null,
  versionHeader: string | undefined,
): Response {
  if (operation === null) return response
  // Nearly every operation has neither: nothing is made to find that out.
  const { deprecation, sunset } = operation?.headers ?? {}
  if (!versionHeader && !deprecation && !sunset) return response
  const own = lifecycleOf(operation)
  const missing = own.length > 0 ? own.filter(([k]) => !response.headers.has(k)) : own
  const out = missing.length
    ? editHeaders(response, (h) => {
        for (const [k, v] of missing) h.set(k, v)
      })
    : response
  return versionHeader ? varyOn(out, versionHeader) : out
}

/**
 * What a server refuses a request with, to throw: an error like the app's, so an API gets JSON and a browser the error
 * page. `fields` go on the answer, and no cache keeps it.
 */
export function refusal(
  headers: Pick<Headers, 'set'>,
  status: number,
  message: string,
  fields: Record<string, string> = {},
): HttpError {
  headers.set('cache-control', 'no-store')
  for (const [name, value] of Object.entries(fields)) headers.set(name, value)
  return error(status, message)
}

/** Copies headers set during the request (cookies, etc.) onto a response thrown or returned early. */
export function withHeaders(response: Response, headers: Headers): Response {
  if (headers.keys().next().done) return response
  if (isUpgrade(response)) {
    try {
      for (const [k, v] of headers)
        if (!response.headers.has(k) || k === 'set-cookie') response.headers.append(k, v)
    } catch {
      // immutable headers: the upgrade goes as is
    }
    return response
  }
  const merged = new Headers(response.headers)
  for (const [k, v] of headers) if (!merged.has(k) || k === 'set-cookie') merged.append(k, v)
  const { status, statusText } = response
  return inPlaceOf(response, new Response(response.body, { status, statusText, headers: merged }))
}

/** The methods that may change something (all but the safe ones, RFC 9110 §9.2.1). */
export const UNSAFE: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * The answer to a change lets go of the pages the browser made ahead: they show what was there before it. An app's own
 * `Clear-Site-Data` stays.
 */
export function clearPagesAhead(request: Request, response: Response): Response {
  if (!UNSAFE.has(request.method) || response.status >= 400) return response
  return editHeaders(response, (h) => h.append('clear-site-data', CLEAR_PAGES_AHEAD))
}

/** Says that the visitor's session ended or another one began: to the router, and to the service worker of `pwa`. */
const tell = (response: Response): Response =>
  editHeaders(response, (h) => h.set(NAV_HEADER, 'session'))

/**
 * Whether the client router sent a form with this request, or a form's answer led here: a redirect after a post is
 * asked for with `GET`, and with the key that only forms have.
 */
const ofForm = ({ method, headers }: Request): boolean =>
  method === 'POST' || headers.has('idempotency-key')

/**
 * What the client router has to be told, as its `fetch` follows a redirect without a word: a form that leads to another
 * origin, which only a document can follow without CORS, and (`session`) that the visitor's session ended or another one
 * began. The router then lets the document go to where the answer leads. (Not after a `307` or `308` to a form: that one
 * is sent again there.)
 */
export function navigationRedirect(
  request: Request,
  response: Response,
  session = false,
): Response {
  // The answer first: on Deno nobody can read the headers of a request that has become a WebSocket.
  if (isUpgrade(response)) return response
  // Only an answer that leads elsewhere is another one for the client router.
  if (!session && (response.status < 300 || response.status > 399)) return response
  // The service worker of `pwa` listens for it as well, whoever asks.
  if (request.headers.get(NAV_HEADER) !== '1') return session ? tell(response) : response
  const target = response.headers.get('location')
  const leads = [301, 302, 303, ...(UNSAFE.has(request.method) ? [] : [307, 308])]
  const to =
    leads.includes(response.status) && target && URL.canParse(target, request.url)
      ? new URL(target, request.url)
      : null
  const away = to?.origin !== new URL(request.url).origin
  if (!to || !/^https?:$/.test(to.protocol) || !(session || (away && ofForm(request))))
    return session ? tell(response) : response
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  if (away) headers.set('location', to.href)
  headers.set(NAV_HEADER, session ? 'session' : 'redirect')
  headers.set('cache-control', 'private, no-store')
  void response.body?.cancel().catch(() => {})
  const told = new Response(null, { status: 204, headers })
  defaulted.set(told, PERSONAL)
  return told
}
