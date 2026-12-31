/**
 * HTTP rules more than one area applies: cookies, `Vary`, `If-None-Match`, request ids, status titles and
 * `Retry-After`. One copy each here; the Rust runtime's are in `crates/fyrqo/src/http_rules.rs`, and
 * `scripts/http-parity.test.ts` checks the two agree.
 */

import type { CookieOptions } from '#router'
import { buffered } from './bodies.ts'
import { HEADER_KEY } from './keys-server.ts'

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** Whether `name` can be a cookie's name (an RFC 9110 token). */
export const isCookieName = (name: string): boolean => COOKIE_NAME.test(name)

/** A `Set-Cookie` header value. */
export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  if (!isCookieName(name)) throw new Error(`[fyrqo] invalid cookie name: ${JSON.stringify(name)}`)
  const sameSite = options.sameSite ?? 'lax'
  const secure = options.secure ?? true
  if (sameSite === 'none' && !secure)
    throw new Error(`[fyrqo] cookie ${name}: SameSite=None needs Secure`)
  if (name.startsWith('__Host-') && (!secure || options.domain || (options.path ?? '/') !== '/'))
    throw new Error(`[fyrqo] cookie ${name}: a __Host- cookie needs Secure, Path=/ and no Domain`)
  if (name.startsWith('__Secure-') && !secure)
    throw new Error(`[fyrqo] cookie ${name}: a __Secure- cookie needs Secure`)
  let out = `${name}=${encodeURIComponent(value)}`
  if (options.maxAge !== undefined) out += `; Max-Age=${Math.floor(options.maxAge)}`
  if (options.expires) out += `; Expires=${options.expires.toUTCString()}`
  if (options.domain) out += `; Domain=${options.domain}`
  out += `; Path=${options.path ?? '/'}`
  if (secure) out += '; Secure'
  if (options.httpOnly ?? true) out += '; HttpOnly'
  out += `; SameSite=${sameSite[0]?.toUpperCase()}${sameSite.slice(1)}`
  if (options.partitioned) out += '; Partitioned'
  if (options.priority)
    out += `; Priority=${options.priority[0]?.toUpperCase()}${options.priority.slice(1)}`
  return out
}

/**
 * The cookies of a `Cookie` header, decoded. The first of two with one name wins (browsers send the most specific
 * path first); a value that is not valid percent-encoding is kept as it is.
 */
export function parseCookies(header: string | null | undefined): Record<string, string> {
  // Without a prototype: `toString` is no cookie, and one may be named `__proto__`.
  const out: Record<string, string> = Object.create(null)
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at < 1) continue
    const name = pair.slice(0, at).trim()
    if (!isCookieName(name) || name in out) continue
    let value = pair.slice(at + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length > 1) value = value.slice(1, -1)
    try {
      out[name] = decodeURIComponent(value)
    } catch {
      out[name] = value
    }
  }
  return out
}

/** One cookie of a `Cookie` header, by the rules of `parseCookies`. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  return parseCookies(header)[name]
}

/** RFC 9110 §13.1.2: whether `If-None-Match` matches an ETag (weak comparison, as for GET and HEAD). */
export function noneMatch(header: string | null | undefined, tag: string): boolean {
  if (!header) return false
  const bare = tag.replace(/^W\//, '')
  return header.split(',').some((t) => {
    const v = t.trim()
    return v === '*' || v.replace(/^W\//, '') === bare
  })
}

/** `vary` with `field` added, or `null` when it is already there (or `*`, which varies on everything). */
export function varyWith(vary: string | null, field: string): string | null {
  const listed = (vary ?? '').split(',').map((v) => v.trim().toLowerCase())
  if (listed.includes('*') || listed.includes(field.toLowerCase())) return null
  return vary ? `${vary}, ${field}` : field
}

/** Whether a request id the client sent may be used: 1 to 128 letters, digits and `_.:-`. */
export const isRequestId = (id: string): boolean => /^[\w.:-]{1,128}$/.test(id)

/** RFC 9110 reason phrases, for problem titles and the OpenAPI document's response descriptions. */
export const STATUS_TITLES: Readonly<Record<number, string>> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  406: 'Not Acceptable',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  426: 'Upgrade Required',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

/** A status's title for an RFC 9457 problem: its reason phrase, or `Error`. */
export const statusTitle = (status: number): string => STATUS_TITLES[status] ?? 'Error'

/**
 * A `Retry-After` value (RFC 9110 §10.2.3) in milliseconds from `now`: delay-seconds or an HTTP-date, never below 0.
 * `undefined` when there is none or it is malformed. The Rust runtime does the same (`http_rules::retry_after`), and
 * `crates/fyrqo/tests/fixtures/retry-after.json` holds the cases both pass.
 */
export function retryAfter(value: string | null, now = Date.now()): number | undefined {
  const v = value?.trim()
  if (!v) return undefined
  // An HTTP-date always names its day (all three forms RFC 9110 accepts), so a bare number that isn't
  // delay-seconds (`-5`, `1.5`) is no date either.
  const ms = /^\d+$/.test(v)
    ? Number(v) * 1000
    : /[a-z]/i.test(v)
      ? Date.parse(v) - now
      : Number.NaN
  return Number.isNaN(ms) ? undefined : Math.max(0, ms)
}

/** Whether an answer with `status` has no body (204, 205, 304). Node and Deno make none that has both. */
export const isBodyless = (status: number): boolean => [204, 205, 304].includes(Math.trunc(status))

/** The methods that Fetch forbids: a `Request` cannot have one, however it is written. */
export const isForbiddenMethod = (method: string): boolean =>
  /^(?:connect|trace|track)$/i.test(method)

/**
 * What a server answers a method that no app is asked for: 405 for one that Fetch forbids, 501 for `get`. Names of
 * methods are case-sensitive (RFC 9110 §9.1), and `Request` would make a `GET` of it. `undefined` for any other.
 */
export function methodRefusal(method: string): 405 | 501 | undefined {
  if (isForbiddenMethod(method)) return 405
  const known = /^(?:delete|get|head|options|patch|post|put)$/i.test(method)
  return known && method !== method.toUpperCase() ? 501 : undefined
}

/** An RFC 9457 `application/problem+json` response. */
export function problemJson(body: object, status: number): Response {
  if (isBodyless(status)) return new Response(null, { status })
  return buffered(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })
}

/**
 * An error as a server writes it for a request that does not take HTML: an RFC 9457 problem. `message` repeats
 * `detail`, where clients of earlier versions read it.
 */
export const errorJson = (status: number, detail: string): Response =>
  problemJson(
    { type: 'about:blank', title: statusTitle(status), status, detail, message: detail },
    status,
  )

/** The 400 every validated route can answer with (same bytes on the Rust runtime). */
export const invalidJson = (errors: readonly { path: string; message: string }[]): Response =>
  problemJson(
    {
      type: 'about:blank',
      title: statusTitle(400),
      status: 400,
      detail: 'The request is invalid.',
      errors,
    },
    400,
  )

/** A `Content-Type` (or `Accept` range) without its parameters, lowercase: `application/json`; `''` for none. */
export const mediaType = (header: string | null | undefined): string =>
  (header ?? '').split(';')[0]?.trim().toLowerCase() ?? ''

/** One `Accept` range: its type, its weight, and its place in the header. */
interface Range {
  type: string
  q: number
  at: number
}

/** The ranges of an `Accept` header (RFC 9110 §12.5.1); a missing or empty one accepts anything. */
function ranges(accept: string | null | undefined): Range[] {
  const out: Range[] = []
  const list = (accept ?? '').trim() === '' ? '*/*' : (accept ?? '')
  for (const [at, part] of list.split(',').entries()) {
    const [head = '', ...params] = part.split(';')
    let type = head.trim().toLowerCase()
    // `*` alone, as some clients send it, is the range of any type.
    if (type === '*') type = '*/*'
    if (!/^[^/\s]+\/[^/\s]+$/.test(type)) continue
    let q = 1
    for (const p of params) {
      const [k, v] = p.split('=').map((x) => x.trim())
      if (k?.toLowerCase() === 'q')
        q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(v ?? '') ? Number(v) : -1
    }
    // A weight that isn't one (`q=2`, `q=x`) drops the range rather than guessing.
    if (q >= 0) out.push({ type, q, at })
  }
  return out
}

/**
 * Content negotiation (RFC 9110 §12.5.1): which of `offered` (media types, the server's preferred first) `accept`
 * asks for, by index; -1 when it accepts none. Each offer takes the weight of the most specific range that covers
 * it (`type/subtype`, then `type/*`, then the range of any type); the highest weight wins, then the more specific range, then the
 * range the client listed first, then the server's order. `q=0` refuses a type. The Rust runtime does the same
 * (`http_rules::negotiate`), and `crates/fyrqo/tests/fixtures/negotiation.json` holds the cases both pass.
 */
export function negotiate(accept: string | null | undefined, offered: readonly string[]): number {
  const list = ranges(accept)
  let best = -1
  let key: [number, number, number] = [0, -1, 0]
  for (const [i, offer] of offered.entries()) {
    const type = mediaType(offer)
    const main = type.split('/')[0] ?? ''
    let match: [number, number, number] | undefined
    for (const r of list) {
      const s = r.type === type ? 2 : r.type === `${main}/*` ? 1 : r.type === '*/*' ? 0 : -1
      if (s < 0) continue
      if (!match || s > match[1]) match = [r.q, s, r.at]
    }
    if (!match || match[0] <= 0) continue
    const [q, s, at] = match
    if (best < 0 || q > key[0] || (q === key[0] && (s > key[1] || (s === key[1] && at < key[2])))) {
      best = i
      key = match
    }
  }
  return best
}

/** Whether a `Cache-Control` value forbids sharing the response (`private`, `no-store`; RFC 9111 §5.2.2). */
export function notShared(cacheControl: string | null | undefined): boolean {
  if (!cacheControl) return false
  return cacheControl.split(',').some((d) => {
    const name = d.split('=', 1)[0]?.trim().toLowerCase()
    return name === 'private' || name === 'no-store'
  })
}

/**
 * What `request.headers.get(name)` gives; `name` in small letters. The Node host makes the `Headers` of a request in
 * JavaScript, each line of them checked again, and most requests are answered after a look at one or two.
 */
export function sentHeader(request: Request, name: string): string | null {
  const own: unknown = HEADER_KEY in request ? request[HEADER_KEY] : undefined
  if (typeof own !== 'function') return request.headers.get(name)
  const value: unknown = Reflect.apply(own, request, [name])
  return typeof value === 'string' ? value : null
}
