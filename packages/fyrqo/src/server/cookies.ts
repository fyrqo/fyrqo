/**
 * `ctx.cookies` (RFC 0018): read the request's cookies, and set or delete them on the response. Cookies are
 * `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/` unless an option says otherwise.
 */

import { parseCookies, serializeCookie } from '#config/http'
import type { Cookies } from '#router'

export { parseCookies, serializeCookie }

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
    for (const line of set) take(jar, line)
    return jar
  }
  const cookies: Cookies = {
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
  readers.set(cookies, read)
  return cookies
}

/** What the cookies of a request are read from. */
const readers = new WeakMap<Cookies, () => Record<string, string>>()

/** The `Set-Cookie` value `line` counts among `cookies` from now on, whoever has put it on the answer. */
export function cookieLine(cookies: Cookies, line: string): void {
  const jar = readers.get(cookies)?.()
  if (jar) take(jar, line)
}

function take(jar: Record<string, string>, line: string): void {
  if (/;\s*max-age=0\s*(?:;|$)/i.test(line)) delete jar[line.slice(0, line.indexOf('='))]
  else Object.assign(jar, parseCookies(line.split(';', 1)[0] ?? ''))
}
