/**
 * `ctx.cookies` (RFC 0018): read the request's cookies, and set or delete them on the response. Cookies are
 * `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/` unless an option says otherwise.
 */

import { isCookieName, parseCookies } from '#config/http'
import type { CookieOptions, Cookies } from '#router'

export { parseCookies }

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
 * The value of one cookie in a `Cookie` header, as `ctx.cookies.get` reads it: a header without its name is not
 * parsed, so a request without the cookie pays a search.
 */
export function cookieNamed(header: string | null, name: string): string | undefined {
  return header?.includes(name) ? parseCookies(header)[name] : undefined
}

/** `ctx.setHeader` over the headers of an answer. `Set-Cookie` holds one cookie, so each is added to those before it. */
export const headerSetter =
  (headers: Pick<Headers, 'append' | 'set'>) =>
  (name: string, value: string): void =>
    name.toLowerCase() === 'set-cookie' ? headers.append(name, value) : headers.set(name, value)

/**
 * `ctx.cookies` over a request's `Cookie` header, appending `Set-Cookie` to `headers`. `found` is told when a cookie is
 * read that is there. `set`: the `Set-Cookie` values that the answer has already.
 */
export function createCookies(
  request: Request,
  headers: Pick<Headers, 'append'>,
  found: () => void = () => {},
  set: readonly string[] = [],
): Cookies {
  let jar: Record<string, string> | undefined
  const read = (): Record<string, string> => {
    if (jar) return jar
    jar = parseCookies(request.headers.get('cookie'))
    for (const line of set) {
      if (/;\s*max-age=0\s*(?:;|$)/i.test(line)) delete jar[line.slice(0, line.indexOf('='))]
      else Object.assign(jar, parseCookies(line.split(';', 1)[0] ?? ''))
    }
    return jar
  }
  return {
    get(name) {
      const value = read()[name]
      if (value !== undefined) found()
      return value
    },
    getAll() {
      const all = { ...read() }
      if (Object.keys(all).length > 0) found()
      return all
    },
    set(name, value, options) {
      headers.append('set-cookie', serializeCookie(name, value, options))
      read()[name] = value
    },
    delete(name, options = {}) {
      headers.append(
        'set-cookie',
        serializeCookie(name, '', { ...options, maxAge: 0, expires: new Date(0) }),
      )
      delete read()[name]
    },
  }
}
