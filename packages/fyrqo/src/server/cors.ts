import { readEnv } from '#config'
import { CORS_MAX_AGE, CORS_METHODS, CORS_PROBE_HEADER } from '#config/defaults'
import { varyWith } from '#config/http'
import type { CorsOptions } from '#spec'
import { platformEnv } from './platform.ts'
import { isUpgrade } from './upgrade.ts'

export type { CorsOptions }

/** Fails at startup on a configuration browsers would reject. */
export function checkCors(cors: CorsOptions): void {
  if (!Array.isArray(cors.origins) || (cors.origins.length === 0 && !cors.originsEnv))
    throw new Error('[fyrqo] cors.origins must list at least one origin (or "*").')
  checkOrigins(cors.origins, cors, 'cors')
  // What the process has is looked at now: a server whose list is wrong does not start.
  corsOrigins(cors, undefined)
}

function checkOrigins(origins: readonly string[], cors: CorsOptions, where: string): void {
  if (cors.credentials && origins.includes('*'))
    throw new Error(
      `[fyrqo] ${where}: "*" cannot be combined with credentials; list the origins instead.`,
    )
  for (const o of origins)
    if (o !== '*' && !/^[a-z][a-z0-9+.-]*:\/\/[^/]+$/i.test(o))
      throw new Error(`[fyrqo] ${where}: "${o}" is not an origin (scheme://host[:port], no path).`)
}

/** What the variable of each `originsEnv` said last: one value in a process, so it is read once, not per request. */
const named = new WeakMap<CorsOptions, { raw: string; origins: readonly string[] }>()

/** The origins `cors` allows on this host: those of its variable `originsEnv` where that is set, else `origins`. */
export function corsOrigins(cors: CorsOptions, platform: unknown): readonly string[] {
  const name = cors.originsEnv
  if (!name) return cors.origins
  const bound = platformEnv(platform)?.[name]
  const raw = typeof bound === 'string' ? bound : (readEnv(name) ?? '')
  const last = named.get(cors)
  if (last?.raw === raw) return last.origins
  const own = raw.split(/[\s,]+/).filter(Boolean)
  checkOrigins(own, cors, `cors: ${name}`)
  const origins = own.length > 0 ? own : cors.origins
  named.set(cors, { raw, origins })
  return origins
}

/** The allowed origin to echo for this request, or `null`. */
export function allowedOrigin(
  request: Request,
  cors: CorsOptions,
  platform?: unknown,
): string | null {
  const origin = request.headers.get('origin')
  if (!origin) return null
  const origins = corsOrigins(cors, platform)
  if (origins.includes(origin)) return origin
  return origins.includes('*') ? '*' : null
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
export function preflight(request: Request, cors: CorsOptions, platform?: unknown): Response {
  const origin = allowedOrigin(request, cors, platform)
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
export function withCors(
  request: Request,
  response: Response,
  cors: CorsOptions,
  platform?: unknown,
): Response {
  // On Deno nobody can read the headers of its request any more.
  if (isUpgrade(response)) return response
  const origin = allowedOrigin(request, cors, platform)
  const vary = varyWith(response.headers.get('vary'), 'origin')
  if (!origin) {
    if (vary !== null) setHeader(response, 'vary', vary)
    return response
  }
  const out = mutable(response)
  setHeader(out, 'access-control-allow-origin', origin)
  if (cors.credentials) setHeader(out, 'access-control-allow-credentials', 'true')
  if (cors.exposeHeaders?.length)
    setHeader(out, 'access-control-expose-headers', cors.exposeHeaders.join(', '))
  if (vary !== null) setHeader(out, 'vary', vary)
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
export const corsCode = { check: checkCors, isPreflight, origins: corsOrigins, preflight, withCors }
