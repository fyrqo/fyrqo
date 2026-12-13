/**
 * `ctx.cookies` (RFC 0018): read the request's cookies, and set or delete them on the response. Cookies are
 * `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/` unless an option says otherwise.
 */

import type { CookieOptions, Cookies } from '#router'

const NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/** The cookies of a `Cookie` header, decoded (a value that is not valid percent-encoding is kept as it is). */
export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at < 1) continue
    const name = pair.slice(0, at).trim()
    if (!NAME.test(name) || Object.hasOwn(out, name)) continue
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

/** A `Set-Cookie` header value. */
export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  if (!NAME.test(name)) throw new Error(`[fyrqo] invalid cookie name: ${JSON.stringify(name)}`)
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

/** `ctx.cookies` over a request's `Cookie` header, appending `Set-Cookie` to `headers`. */
export function createCookies(request: Request, headers: Headers): Cookies {
  let jar: Record<string, string> | undefined
  const read = (): Record<string, string> => {
    jar ??= parseCookies(request.headers.get('cookie'))
    return jar
  }
  return {
    get: (name) => read()[name],
    getAll: () => ({ ...read() }),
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
