/**
 * `credentials()`: the typed client's credentials for operations that declare `security` (RFC 0019 §5). A module of
 * its own, as `backoff()` is: apps whose client sends no credentials carry none of it.
 */
import { MISSING_CREDENTIAL_TYPE } from '#config/api'
import type { ClientAuth, ClientRequest } from './client.ts'

/**
 * A scheme an operation asked for (a 401's `WWW-Authenticate`): an `http` one (`bearer`, `basic`…, lower case),
 * or an API key in a header, the query or a cookie.
 */
export type AuthScheme =
  | { type: 'http'; scheme: string }
  | { type: 'apiKey'; in: 'header' | 'query' | 'cookie'; name: string }

/** The credential for `scheme` (a token, a key), or nothing to send none. */
export type AuthHook = (
  scheme: AuthScheme,
) => string | null | undefined | Promise<string | null | undefined>

/**
 * The schemes a `WWW-Authenticate` value challenges, in order (RFC 9110 §11.6.1): `Bearer` is `{ type: 'http',
 * scheme: 'bearer' }`, and Fyrqo's `ApiKey name="X-Api-Key", in="header"` an API key.
 */
export function challenges(header: string): AuthScheme[] {
  const out: AuthScheme[] = []
  /** The challenge being read: its scheme, lower case, and its parameters. */
  let scheme = ''
  let params: Record<string, string> = {}
  const close = (): void => {
    const { name, in: where = 'header' } = params
    if (scheme === 'apikey') {
      if (name && (where === 'header' || where === 'query' || where === 'cookie'))
        out.push({ type: 'apiKey', in: where, name })
    } else if (scheme) out.push({ type: 'http', scheme })
  }
  // A token alone starts a challenge; `name=value` (quoted or not) is a parameter of the current one.
  for (const [, token = '', value] of header.matchAll(
    /([^\s,=]+)(?:\s*=\s*("(?:[^"\\]|\\.)*"|[^\s,]*))?/g,
  )) {
    const key = token.toLowerCase()
    if (value === undefined) {
      close()
      scheme = key
      params = Object.create(null)
    } else if (scheme) {
      params[key] = value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value
    }
  }
  close()
  return out
}

/** Puts `credential` where `scheme` says: `Authorization`, a header, the query or a cookie. */
function present(request: ClientRequest, scheme: AuthScheme, credential: string): void {
  const h = request.init.headers
  const pair = (name: string): string =>
    `${encodeURIComponent(name)}=${encodeURIComponent(credential)}`
  if (scheme.type === 'http')
    h.set(
      'authorization',
      `${scheme.scheme.charAt(0).toUpperCase()}${scheme.scheme.slice(1)} ${credential}`,
    )
  else if (scheme.in === 'header') h.set(scheme.name, credential)
  else if (scheme.in === 'cookie')
    // A browser sends its own cookies and drops this header: there, the cookie is the browser's to keep.
    h.set('cookie', [h.get('cookie'), pair(scheme.name)].filter(Boolean).join('; '))
  else request.url += `${request.url.includes('?') ? '&' : '?'}${pair(scheme.name)}`
}

/**
 * Credentials for the typed client (`createClient({ auth: credentials((scheme) => token) })`). An operation that
 * answers 401 with a challenge is remembered with the first scheme `hook` has a credential for, and from then on each
 * call of it carries the credential from the start (`hook` is asked each time, so a refreshed token is sent). The
 * call that got the 401 goes again, once, only when it is Fyrqo's own missing-credential problem: that one comes
 * before the guards, hooks and handler, so nothing of the app ran. Any other 401 (a handler's, a guard's, after a
 * write perhaps) is the answer. Operations that never answer 401 never get a credential.
 *
 * It is not `fetch`'s `credentials`: the cookies a browser keeps for another origin go with
 * `createClient({ init: { credentials: 'include' } })`.
 */
export function credentials(hook: AuthHook): ClientAuth {
  /** The scheme each operation (`GET /api/me`) was challenged with. */
  const secured = new Map<string, AuthScheme>()
  return {
    async add(request, operation) {
      const scheme = secured.get(operation)
      if (!scheme) return
      const credential = await hook(scheme)
      if (credential) present(request, scheme, credential)
    },
    async challenge(response, operation) {
      for (const scheme of challenges(response.headers.get('www-authenticate') ?? ''))
        if (await hook(scheme)) {
          secured.set(operation, scheme)
          return response
            .clone()
            .json()
            .then(
              // `json()` is `unknown` under some hosts' types (Workers): read the field without assuming a shape.
              (p: unknown) => Reflect.get(Object(p), 'type') === MISSING_CREDENTIAL_TYPE,
              () => false,
            )
        }
      return false
    },
  }
}
