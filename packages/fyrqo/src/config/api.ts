/**
 * The API contract rules both runtimes apply to a request (RFC 0019 §4, §5): whether it carries the credential a
 * route's `security` asks for, the `WWW-Authenticate` challenges of a 401, the `Deprecation` (RFC 9745) and `Sunset`
 * (RFC 8594) headers of a route, and the path a version header picks. One copy here; the Rust runtime's are in
 * `crates/fyrqo/src/api_rules.rs`, and both test `crates/fyrqo/tests/fixtures/api.json`.
 */

/** A security scheme as the runtimes check a request for it: an entry of `api.security`, trimmed. */
export interface SecurityCheck {
  type: string
  scheme?: string | undefined
  in?: string | undefined
  name?: string | undefined
}

/** Where a credential can be: the request's headers, query and cookies. */
export interface CredentialSource {
  header(name: string): string | null | undefined
  query(name: string): string | null | undefined
  cookie(name: string): string | null | undefined
}

/** `api.version` as the runtimes read it: the header, and where a version's endpoints are (`/api` and `v{version}`). */
export interface VersionRule {
  header: string
  prefix: string
  segment: string
  default?: string | undefined
}

const SPACE = /^[ \t]+|[ \t]+$/g

/**
 * Whether the request has the credential `scheme` describes, where it says: an `apiKey` in its header, query or
 * cookie, an `http` scheme in `Authorization` (`Bearer <token>`), `oauth2` and `openIdConnect` as a bearer token.
 * Only that it is there and not empty: checking it is the app's (a guard or a `before` hook). `mutualTLS` is the
 * TLS layer's, which the app never sees: it passes.
 */
export function hasCredential(scheme: SecurityCheck, from: CredentialSource): boolean {
  if (scheme.type === 'mutualTLS') return true
  if (scheme.type === 'apiKey') {
    const name = scheme.name ?? ''
    if (name === '') return false
    const value =
      scheme.in === 'query'
        ? from.query(name)
        : scheme.in === 'cookie'
          ? from.cookie(name)
          : from.header(name)
    return (value ?? '') !== ''
  }
  const want = scheme.type === 'http' ? (scheme.scheme ?? '') : 'bearer'
  const value = (from.header('authorization') ?? '').replace(SPACE, '')
  const at = value.indexOf(' ')
  if (at < 1) return false
  return (
    value.slice(0, at).toLowerCase() === want.toLowerCase() &&
    value.slice(at + 1).replace(SPACE, '') !== ''
  )
}

const quoted = (value: string): string => `"${value.replace(/["\\]/g, '\\$&')}"`

/**
 * The `WWW-Authenticate` challenge for `scheme` (`Bearer`, `Basic realm="basicAuth"`), none for `mutualTLS`. A Basic
 * challenge needs a realm (RFC 7617): the scheme's name in `api.security`, which the document shows too.
 */
export function challengeOf(scheme: SecurityCheck, realm: string): string | undefined {
  if (scheme.type === 'mutualTLS') return undefined
  if (scheme.type === 'apiKey')
    return `ApiKey name=${quoted(scheme.name ?? '')}, in=${quoted(scheme.in ?? 'header')}`
  const name = scheme.type === 'http' ? (scheme.scheme ?? '') : 'bearer'
  if (name === '') return undefined
  const title = name.charAt(0).toUpperCase() + name.slice(1)
  return title.toLowerCase() === 'basic' ? `${title} realm=${quoted(realm)}` : title
}

/**
 * Whether a request may go on to an operation that names `security` (any one of the schemes is enough; `[]` is
 * public), or the `WWW-Authenticate` value of its 401: each scheme's challenge, in order, once each.
 */
export function missingCredential(
  security: readonly string[],
  schemes: Readonly<Record<string, SecurityCheck>>,
  from: CredentialSource,
): string | undefined {
  if (security.length === 0) return undefined
  const challenges: string[] = []
  for (const name of security) {
    // A name `api.security` lacks is refused at build time; here it lets nothing through.
    const scheme = Object.hasOwn(schemes, name) ? schemes[name] : undefined
    if (!scheme) continue
    if (hasCredential(scheme, from)) return undefined
    const challenge = challengeOf(scheme, name)
    if (challenge !== undefined && !challenges.includes(challenge)) challenges.push(challenge)
  }
  return challenges.join(', ')
}

/** The 401 detail both runtimes send when an operation's `security` finds no credential. */
export const MISSING_CREDENTIAL = 'The request has no credential this operation accepts.'

/**
 * The problem `type` of that 401 (a `tag:` URI, RFC 4151): what tells the typed client that nothing of the app ran,
 * so the request may go again with a credential. A 401 the app sends itself is never sent again.
 */
export const MISSING_CREDENTIAL_TYPE = 'tag:fyrqo.com,2026:missing-credential'

/** An ISO 8601 date (`2027-06-30`, the start of that day in UTC) or date and time with its offset. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/

/** A `deprecated` or `sunset` value as milliseconds since the epoch; a `TypeError` for anything not a date. */
export function instant(value: Date | string, key: string): number {
  const ms =
    value instanceof Date ? value.getTime() : ISO_DATE.test(value) ? Date.parse(value) : Number.NaN
  if (Number.isNaN(ms))
    throw new TypeError(
      `[fyrqo] route(): \`${key}\` must be a Date or an ISO 8601 date ('2027-06-30', or a time with its offset), not ${JSON.stringify(String(value))}`,
    )
  return ms
}

/** The headers a route's `deprecated` and `sunset` send. */
export interface LifecycleHeaders {
  /** RFC 9745: a Structured Field date, `@` and Unix seconds. Only for a date: `true` has no header form. */
  deprecation?: string
  /** RFC 8594: an HTTP-date. */
  sunset?: string
}

/** `Deprecation` and `Sunset` for a route's `deprecated` (`true`, a `Date` or an ISO date) and `sunset`. */
export function lifecycleHeaders(
  deprecated: boolean | Date | string | undefined,
  sunset: Date | string | undefined,
): LifecycleHeaders {
  const out: LifecycleHeaders = {}
  if (deprecated !== undefined && typeof deprecated !== 'boolean')
    out.deprecation = `@${Math.floor(instant(deprecated, 'deprecated') / 1000)}`
  if (sunset !== undefined) out.sunset = new Date(instant(sunset, 'sunset')).toUTCString()
  return out
}

/** A version a header may name: letters, digits, `_`, `.` and `-`, a letter or digit first (never a path). */
const VERSION = /^[A-Za-z0-9][\w.-]*$/
export const isVersion = (name: string): boolean => VERSION.test(name)

/**
 * The path a request's version picks (`/users` with `Api-Version: 2` → `/v2/users`), from its header or the
 * default; `undefined` when it names none, one that isn't a version, or the path is outside the rule's prefix.
 */
export function versionedPath(
  rule: VersionRule,
  pathname: string,
  header: string | null | undefined,
): string | undefined {
  const version = header || rule.default
  if (!version || !isVersion(version)) return undefined
  const { prefix } = rule
  if (prefix !== '' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return undefined
  return `${prefix}/${rule.segment.replace('{version}', version)}${pathname.slice(prefix.length)}`
}
