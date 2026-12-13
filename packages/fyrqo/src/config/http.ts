/**
 * HTTP rules both the request handler and the production server apply: cookies, `Vary`, `If-None-Match`, request
 * ids and status titles. One copy each here; the Rust runtime's are in `crates/fyrqo/src/http_rules.rs`, and
 * `scripts/http-parity.test.ts` checks the two agree.
 */

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** Whether `name` can be a cookie's name (an RFC 9110 token). */
export const isCookieName = (name: string): boolean => COOKIE_NAME.test(name)

/**
 * The cookies of a `Cookie` header, decoded. The first of two with one name wins (browsers send the most specific
 * path first); a value that is not valid percent-encoding is kept as it is.
 */
export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at < 1) continue
    const name = pair.slice(0, at).trim()
    if (!isCookieName(name) || Object.hasOwn(out, name)) continue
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
  const cookies = parseCookies(header)
  return Object.hasOwn(cookies, name) ? cookies[name] : undefined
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

/** An RFC 9457 `application/problem+json` response. */
export function problemJson(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })
}
