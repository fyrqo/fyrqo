import { CORS_MAX_AGE, CORS_METHODS, CORS_PROBE_HEADER } from '#config/defaults'

import type { CorsOptions } from '#spec'
import { isUpgrade } from './upgrade.ts'

export type { CorsOptions }

/** Fails at startup on a configuration browsers would reject. */
export function checkCors(cors: CorsOptions): void {
  if (!Array.isArray(cors.origins) || cors.origins.length === 0)
    throw new Error('[fyrqo] cors.origins must list at least one origin (or "*").')
  if (cors.credentials && cors.origins.includes('*'))
    throw new Error(
      '[fyrqo] cors: "*" cannot be combined with credentials; list the origins instead.',
    )
  for (const o of cors.origins)
    if (o !== '*' && !/^[a-z][a-z0-9+.-]*:\/\/[^/]+$/i.test(o))
      throw new Error(`[fyrqo] cors: "${o}" is not an origin (scheme://host[:port], no path).`)
}

/** The allowed origin to echo for this request, or `null`. */
export function allowedOrigin(request: Request, cors: CorsOptions): string | null {
  const origin = request.headers.get('origin')
  if (!origin) return null
  if (cors.origins.includes(origin)) return origin
  return cors.origins.includes('*') ? '*' : null
}

/** A preflight request (`OPTIONS` with `Access-Control-Request-Method`). */
export function isPreflight(request: Request): boolean {
  return (
    request.method === 'OPTIONS' &&
    request.headers.has('origin') &&
    request.headers.has('access-control-request-method')
  )
}

/** Answers a preflight: 204 with the allowed methods and headers, or 403 for other origins. */
export function preflight(request: Request, cors: CorsOptions): Response {
  const origin = allowedOrigin(request, cors)
  if (!origin) return new Response(null, { status: 403, headers: { vary: 'origin' } })
  const headers = new Headers({
    'access-control-allow-origin': origin,
    'access-control-allow-methods': (cors.methods ?? CORS_METHODS).join(', '),
    'access-control-max-age': String(cors.maxAge ?? CORS_MAX_AGE),
    vary: 'origin, access-control-request-method, access-control-request-headers',
  })
  const asked = request.headers.get('access-control-request-headers')
  const allow = cors.headers ? cors.headers.join(', ') : asked
  if (allow) headers.set('access-control-allow-headers', allow)
  if (cors.credentials) headers.set('access-control-allow-credentials', 'true')
  return new Response(null, { status: 204, headers })
}

/** Adds CORS headers to an actual (non-preflight) response from an allowed origin. A WebSocket takes none. */
export function withCors(request: Request, response: Response, cors: CorsOptions): Response {
  // On Deno nobody can read the headers of its request any more.
  if (isUpgrade(response)) return response
  const origin = allowedOrigin(request, cors)
  const vary = response.headers.get('vary')
  const varies = vary
    ?.toLowerCase()
    .split(/\s*,\s*/)
    .includes('origin')
  if (!origin) {
    if (!varies) setHeader(response, 'vary', vary ? `${vary}, origin` : 'origin')
    return response
  }
  const out = mutable(response)
  setHeader(out, 'access-control-allow-origin', origin)
  if (cors.credentials) setHeader(out, 'access-control-allow-credentials', 'true')
  if (cors.exposeHeaders?.length)
    setHeader(out, 'access-control-expose-headers', cors.exposeHeaders.join(', '))
  if (!varies) setHeader(out, 'vary', vary ? `${vary}, origin` : 'origin')
  return out
}

/** Responses from `fetch` or `Response.redirect` have immutable headers: a copy. */
function mutable(response: Response): Response {
  try {
    response.headers.set(CORS_PROBE_HEADER, '1')
    response.headers.delete(CORS_PROBE_HEADER)
    return response
  } catch {
    return new Response(response.body, response)
  }
}

function setHeader(response: Response, name: string, value: string): void {
  try {
    response.headers.set(name, value)
  } catch {
    // immutable headers: leave as is
  }
}

/** The `cors()` plugin's code on the server (RFC 0031 §1): `createAppHandler` gets it only when the app uses CORS. */
export const corsCode = { check: checkCors, isPreflight, preflight, withCors }
