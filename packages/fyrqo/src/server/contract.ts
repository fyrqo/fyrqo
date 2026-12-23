/**
 * What the request handler enforces of an endpoint's contract (RFC 0019): its `security` (a 401 with
 * `WWW-Authenticate` when the credential is missing), its `Deprecation` and `Sunset` headers, and the endpoint a
 * version header picks. The rules are `#config/api`'s, which the Rust runtime mirrors.
 */
import {
  type LifecycleHeaders,
  lifecycleHeaders,
  MISSING_CREDENTIAL,
  MISSING_CREDENTIAL_TYPE,
  missingCredential,
  type VersionRule,
  versionedPath,
} from '#config/api'
import { API_SECURITY_CHECK } from '#config/defaults'
import { isRecord } from '#config/guards'
import { problemJson, readCookie, statusTitle } from '#config/http'
import type { EndpointModule, RequestContext } from '#router'
import type { ApiOptions } from '#spec'

/** What the handler reads of a method's `route()` spec: its security and its lifecycle headers. */
export interface Operation {
  /** `route({ security })`, when it names any (`[]` included); else `api.defaultSecurity` applies. */
  security: readonly string[] | undefined
  headers: LifecycleHeaders
}

const operations = new WeakMap<object, Operation>()

/**
 * The operation an endpoint answers `method` with (`HEAD` is `GET`'s); `undefined` when it has no handler for it.
 * The spec is read duck-typed, as the document does: the routes may come from another copy of this package.
 */
export function operationOf(endpoint: EndpointModule, method: string): Operation | undefined {
  const fn: unknown = Reflect.get(endpoint, method === 'HEAD' ? 'GET' : method)
  if (typeof fn !== 'function') return undefined
  let op = operations.get(fn)
  if (!op) {
    const spec: unknown = Reflect.get(fn, 'openapi')
    const s = isRecord(spec) ? spec : {}
    const security = Array.isArray(s.security)
      ? s.security.filter((n): n is string => typeof n === 'string')
      : undefined
    const date = (v: unknown): Date | string | undefined =>
      v instanceof Date || typeof v === 'string' ? v : undefined
    op = {
      security,
      headers: lifecycleHeaders(
        typeof s.deprecated === 'boolean' ? s.deprecated : date(s.deprecated),
        date(s.sunset),
      ),
    }
    operations.set(fn, op)
  }
  return op
}

/**
 * The 401 of an operation whose security finds no credential in the request: an RFC 9457 problem with the
 * `WWW-Authenticate` challenges of its schemes. `undefined` lets the request go on, to the guards and hooks that
 * verify the credential.
 */
export function unauthorized(
  api: ApiOptions | undefined,
  op: Operation | undefined,
  ctx: RequestContext,
): Response | undefined {
  // `api.securityCheck: 'document'`: the schemes are the document's and the client's, and the app checks alone.
  if ((api?.securityCheck ?? API_SECURITY_CHECK) === 'document') return undefined
  const names = op && (op.security ?? api?.defaultSecurity)
  if (!names) return undefined
  const headers = ctx.request.headers
  const challenge = missingCredential(names, api?.security ?? {}, {
    header: (name) => headers.get(name),
    query: (name) => ctx.url.searchParams.get(name),
    cookie: (name) => readCookie(headers.get('cookie'), name),
  })
  if (challenge === undefined) return undefined
  ctx.audit('security.missing', { route: ctx.route.id })
  const response = problemJson(
    {
      type: MISSING_CREDENTIAL_TYPE,
      title: statusTitle(401),
      status: 401,
      detail: MISSING_CREDENTIAL,
    },
    401,
  )
  if (challenge) response.headers.set('www-authenticate', challenge)
  return response
}

/** Whether an operation names a credential, whoever checks it: Fyrqo, or the app alone (`securityCheck: 'document'`). */
export const needsCredential = (api: ApiOptions | undefined, op: Operation | undefined): boolean =>
  (op?.security ?? api?.defaultSecurity ?? []).length > 0

/** The headers every answer of an endpoint carries: its operation's `Deprecation` and `Sunset`. */
export function lifecycleOf(op: Operation | undefined): [string, string][] {
  const out: [string, string][] = []
  if (op?.headers.deprecation) out.push(['deprecation', op.headers.deprecation])
  if (op?.headers.sunset) out.push(['sunset', op.headers.sunset])
  return out
}

/**
 * The path `api.version` routes a request to (`/users` with `Api-Version: 2` → `/v2/users`), from its header or the
 * default; `undefined` without a rule or a version.
 */
export function versionPath(rule: VersionRule | undefined, request: Request, pathname: string) {
  return rule && versionedPath(rule, pathname, request.headers.get(rule.header))
}
