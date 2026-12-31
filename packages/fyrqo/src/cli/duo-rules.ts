/**
 * What the rules of the config, of layouts, routes and methods say of the answers of a server in Duoryn (RFC 0019 §7): read
 * by the build once for each route, and written into the program.
 */
import { listText, text } from '#compiler/duoryn'
import { lifecycleHeaders } from '#config/api'
import { API_SECURITY_CHECK } from '#config/defaults'
import { isRecord } from '#config/guards'
import { type HeaderRule, resolveHeaders, wantsNonce } from '#config/headers'
import { notShared } from '#config/http'
import { routeKept } from '#config/paths'
import type { RouteDef } from '#router'
import { ACTION, buildRules, ENDPOINT_METHODS, type ResolvedRules } from '#router/rules'
import type { AppOptions } from '#server'
import type { ApiOptions, CorsOptions, SecurityCheck } from '#spec'

/** Headers of the config by name, in small letters: a value, or `null` for one that no answer may have. */
export type SetHeaders = readonly (readonly [string, string | null])[]

/** The rules that have a form in the program. */
export interface AnswerRules {
  readonly set: SetHeaders
  readonly cors?: CorsOptions | undefined
  /** `Cache-Control`, where the code of the route gives none. */
  readonly cache?: string | undefined
  /** It has a time to answer in. That can only be over while a route waits, so the JavaScript answers one that does. */
  readonly timed?: boolean | undefined
  /** Bytes of a body. The JavaScript refuses a longer one. */
  readonly bodyLimit?: number | undefined
  /** The JavaScript keeps its answers (`revalidate`). */
  readonly revalidate?: ResolvedRules['revalidate']
  /** The request needs a credential of one of them. The JavaScript refuses one that has none. */
  readonly asks?: readonly SecurityCheck[] | undefined
}

/** Headers that an answer has of its own, so a rule for them depends on the answer. */
const OWN_HEADERS = [
  'cache-control',
  'clear-site-data',
  'content-length',
  'content-type',
  'set-cookie',
]

/** Rules that need what the JavaScript has: its counts, its cache, its clock, the hooks of plugins. */
const ELSEWHERE = ['rateLimit', 'prerender', 'plugins'] as const

const code = (name: string): string => `\`${name}\``

/** The headers that a rule sets or removes, in small letters. */
export const namedBy = ({ set, remove = [] }: Omit<HeaderRule, 'path'>): string[] =>
  [...Object.keys(set ?? {}), ...remove].map((name) => name.toLowerCase())

/** Those of `rules` that hold for every address of the route, or the path of one that holds for some of them only. */
function covering<T extends { readonly path: string }>(
  rules: readonly T[],
  pattern: string,
): T[] | string {
  const some = rules.filter(({ path }) => routeKept({ include: [path] }, pattern))
  return some.find(({ path }) => routeKept({ exclude: [path] }, pattern))?.path ?? some
}

const partly = (path: string): string =>
  `the rule for ${code(path)} holds for some of its addresses only`

/** The headers of an answer by the rules, or why they depend on more than the route. */
function headersBy(
  config: readonly HeaderRule[],
  { headers: own, cors }: ResolvedRules,
  packs: boolean,
): SetHeaders | string {
  const rules = [...config, ...(own ? [own] : [])].map((rule) => ({ ...rule, path: '/' }))
  if (wantsNonce(rules)) return 'its answers have a nonce (`security.cspNonce`)'
  const all = resolveHeaders(rules, '/')
  const answers = [...all.keys()].find(
    (name) =>
      OWN_HEADERS.includes(name) ||
      name.startsWith('ratelimit') ||
      ((cors || packs) && name === 'vary') ||
      (packs && name === 'content-encoding') ||
      (cors && name.startsWith('access-control-')),
  )
  return answers ? `a header rule for ${code(answers)}` : [...all]
}

/** What `route()` says of one method: `Deprecation` and `Sunset`, which stand before the rules, and `security`. */
function saidOf(
  method: unknown,
  { securityCheck = API_SECURITY_CHECK, defaultSecurity, security: schemes = {} }: ApiOptions = {},
): { headers: Map<string, string>; asks: SecurityCheck[] | undefined } {
  const spec: unknown = typeof method === 'function' ? Reflect.get(method, 'openapi') : undefined
  const { deprecated, sunset, security = defaultSecurity } = isRecord(spec) ? spec : {}
  const date = (value: unknown) =>
    value instanceof Date || typeof value === 'string' ? value : undefined
  const headers = new Map(Object.entries(lifecycleHeaders(date(deprecated), date(sunset))))
  const names: unknown[] = Array.isArray(security) ? security : []
  if (method === undefined || !names.length || securityCheck === 'document')
    return { headers, asks: undefined }
  // A name that the config does not know lets nobody through.
  const asks = names.flatMap((name) => {
    const scheme = typeof name === 'string' && Object.hasOwn(schemes, name) && schemes[name]
    return scheme ? [scheme] : []
  })
  return { headers, asks }
}

/** The condition that a request has a credential for `scheme`, as `hasCredential` in `config/api.ts` asks for it. */
function credential({ type, scheme = '', in: place, name = '' }: SecurityCheck): string {
  if (type === 'mutualTLS') return 'true'
  if (type !== 'apiKey')
    return `hasScheme(${text((type === 'http' ? scheme : 'bearer').toLowerCase())})`
  if (name === '') return 'false'
  if (place === 'query') return `askedQuery(${text(name)}).getOr("") != ""`
  if (place === 'cookie') return `askedCookie(${text(name)}).getOr("") != ""`
  return `headerList(${text(name)}) != ""`
}

/** What the rules say of the answers of `route`, by the method, or why the JavaScript has to give them. */
export function rulesOfRoute(
  route: RouteDef,
  { headers = [], rules = [], cors, rateLimit = {}, api }: AppOptions,
  /** Answers are compressed, which their headers say. */
  packs = false,
  /** The program counts the route's rate limits. */
  counts = false,
  /** Of what: a page, or the methods of an endpoint. */
  targets: readonly string[] = route.page
    ? ['page']
    : ENDPOINT_METHODS.filter((method) => route.endpoint?.[method] !== undefined),
): Map<string, AnswerRules> | string {
  const { pattern, endpoint } = route
  const named = covering(
    headers.filter((rule) => namedBy(rule).length),
    pattern,
  )
  const byPath = covering(rules, pattern)
  if (!counts && Object.keys(rateLimit).some((path) => routeKept({ include: [path] }, pattern)))
    return `a rule for ${code('rateLimit')}`
  if (typeof named === 'string') return partly(named)
  if (typeof byPath === 'string') return partly(byPath)
  const everywhere = [
    ...(cors ? [{ path: '/', rules: { off: [], from: { cors: 'backend.cors' }, cors } }] : []),
    ...byPath.map((rule) => ({ ...rule, path: '/' })),
  ]
  const out = new Map<string, AnswerRules>()
  for (const target of targets) {
    const all = buildRules(route, target, everywhere)
    const other = ELSEWHERE.find(
      (key) =>
        all[key] !== undefined &&
        all[key] !== false &&
        !(counts && key === 'rateLimit') &&
        // The build's copy of such a route is the first one of its cache, and no file.
        !(all.revalidate && key === 'prerender'),
    )
    if (other) return `a rule for ${code(other)}`
    const set = headersBy(named, all, packs)
    if (typeof set === 'string') return set
    const { cache, bodyLimit, timeout } = all
    const made: unknown = route.page ? undefined : Reflect.get(endpoint ?? {}, target)
    const said = saidOf(made, api)
    const removed = new Set(set.flatMap(([name, value]) => (value === null ? [name] : [])))
    out.set(target === 'page' ? 'GET' : target === ACTION ? 'POST' : target, {
      set: [
        ...set.filter(([name]) => removed.has(name) || !said.headers.has(name)),
        ...[...said.headers].filter(([name]) => !removed.has(name)),
      ],
      asks: said.asks,
      cors: all.cors || undefined,
      cache,
      bodyLimit,
      revalidate: all.revalidate,
      ...(timeout === undefined ? {} : { timed: true }),
    })
  }
  return out
}

/** The routes of the program with the rules of each, by its number. */
type RulesByRoute = readonly (ReadonlyMap<string, AnswerRules> | undefined)[]

/** What `does` makes of the rules of each route and method, as one expression or statement. */
function chosen(
  all: RulesByRoute,
  does: (rules: AnswerRules) => string | undefined,
  none: string,
): string {
  const groups = new Map<string, string[]>()
  let cases = 0
  all.forEach((methods, route) => {
    const made = [...(methods ?? [])].map(([method, rules]) => ({
      method,
      does: does(rules) ?? none,
    }))
    cases += made.length
    const [first] = made
    if (!first) return
    const one = made.every((each) => each.does === first.does)
      ? first.does
      : `match method { ${made
          .map(
            (each) =>
              `${each.method === 'GET' ? '"GET", "HEAD"' : text(each.method)} { ${each.does} }`,
          )
          .join(' ')} else { ${none} } }`
    groups.set(one, [...(groups.get(one) ?? []), String(route)])
  })
  const [only, second] = groups.keys()
  if (!cases || only === undefined) return none
  if (second === undefined) return only
  const some = [...groups].filter(([one]) => one !== none)
  return `match route { ${some.map(([one, routes]) => `${routes.join(', ')} { ${one} }`).join(' ')} else { ${none} } }`
}

/** Whether CDNs follow the header before `Cache-Control` (`keptByNobody` in `server/responses.ts`). */
const isForCdn = (name: string): boolean =>
  name.endsWith('cdn-cache-control') || name === 'surrogate-control'

/** The rules of the routes in the program, by the number of each. */
export function rulesCode(all: RulesByRoute): string {
  const removed = chosen(
    all,
    ({ set }) => {
      const names = set.flatMap(([name, value]) => (value === null ? [name] : []))
      return names.length ? `${listText(names)}.contains(name)` : undefined
    },
    'false',
  )
  const added = chosen(
    all,
    ({ set }) =>
      set
        .flatMap(([name, value]) =>
          value === null
            ? []
            : [
                `if ${isForCdn(name) ? '!alone && ' : ''}!names.contains(${text(name)}) { responseHeader(${text(name)}, ${text(value)}) }`,
              ],
        )
        .join('\n    '),
    '',
  )
  const lists: string[] = []
  const crossed = chosen(
    all,
    ({ cors }) => {
      if (!cors) return undefined
      const { origins, originsEnv, credentials = false, exposeHeaders = [] } = cors
      const named = originsEnv
        ? `originsOn(${text(originsEnv)}, ${listText(origins)}, ${credentials})`
        : listText(origins)
      const made = `Cors { origins: ${named}, credentials: ${credentials}, expose: ${text(exposeHeaders.join(', '))} }`
      if (!lists.includes(made)) lists.push(made)
      return `withCors(answer, CORS_${lists.indexOf(made)})`
    },
    'answer',
  )
  const kept = chosen(
    all,
    ({ cache }) => (cache !== undefined && notShared(cache) ? text(cache) : undefined),
    '""',
  )
  const most = chosen(
    all,
    ({ bodyLimit }) => (bodyLimit === undefined ? undefined : String(bodyLimit)),
    'WHOLE',
  )
  const asks = chosen(
    all,
    ({ asks: schemes }) => schemes && (schemes.map(credential).join(' || ') || 'false'),
    'true',
  )
  return `${lists.map((made, i) => `private const CORS_${i}: Cors${made.includes('originsOn(') ? ' uses env' : ''} = ${made}\n`).join('')}/// More bytes than any body has.
private const WHOLE = 9007199254740991
/// How many bytes a body may have by the rules of a route.
private fn mostOf(route: Int, method: Text) -> Int { return ${most} }
/// Whether a request has a credential, where \`security\` asks for one.
private fn mayAsk(route: Int, method: Text) -> Bool uses net { return ${asks} }
/// The answer with what \`cors\` says of it.
private fn crossed(route: Int, method: Text, answer: Answer) -> Answer uses net, env { return ${crossed} }
/// The \`Cache-Control\` that a rule gives every answer of a route which has none, an error as well: no cache may keep it.
private fn keptByRule(route: Int, method: Text) -> Text { return ${kept} }
/// Whether a rule takes the header \`name\` away from the answers of a route.
private fn isTaken(route: Int, method: Text, name: Text) -> Bool { return ${removed} }
/// Sets the headers of the rules that an answer has not set itself. \`alone\`: a CDN would follow those of its own.
private fn configured(route: Int, method: Text, names: List<Text>, alone: Bool) uses net {
    ${added}
}`
}
