/**
 * Rate limits in a server in Duoryn: the program counts each request once, for its own answers and for those of the
 * JavaScript, which gets the counts with the request (`COUNTED_HEADER`) and refuses it when one is over its limit.
 */
import { text } from '#compiler/duoryn'
import { KV_DRIVER, RATE_LIMIT_IPV6_PREFIX, RATE_LIMIT_KEY } from '#config/defaults'
import { DUORYN_LIMIT_MOST } from '#config/defaults-duoryn'
import { routeKept } from '#config/paths'
import type { RouteDef } from '#router'
import { ACTION, buildRules, ENDPOINT_METHODS } from '#router/rules'
import type { AppOptions } from '#server'
import type { RateLimitRule, ServeOptions } from '#spec'
import type { ResolvedConfig } from './config.ts'
import { ownDrivers } from './worker-state.ts'

type Named = readonly [name: string, rule: RateLimitRule]

/** What counts for a method of a route. `''`: for every method that the route does not name. */
type ByMethod = ReadonlyMap<string, readonly Named[]>

/** Whom the server believes who a visitor is. */
export type Trusted = Pick<ServeOptions, 'trustProxy' | 'forwardedHeaders'>

/** The limits of the app that the program counts. */
export interface ServedLimits {
  /** By the pattern of a route, also of those that the JavaScript answers. */
  readonly routes: ReadonlyMap<string, ByMethod>
  /** How the program finds who asks. */
  readonly trust: Trusted
}

/** What counts for `route`, or the limits among it that only a request can tell. */
function limitsOfRoute(
  route: RouteDef,
  { rateLimit = {}, rules }: AppOptions,
): { all: ByMethod; unsure: Named[] } {
  const { pattern, page, endpoint } = route
  const paths = Object.entries(rateLimit).filter(([path]) =>
    routeKept({ include: [path] }, pattern),
  )
  const partly = ({ path }: { path: string }): boolean =>
    routeKept({ include: [path] }, pattern) && routeKept({ exclude: [path] }, pattern)
  const unsure = paths.filter(([path]) => partly({ path }))
  const ofTarget = (target: string): Named[] => {
    const { rateLimit: own } = buildRules(route, target, rules)
    if (own && page && endpoint) unsure.push([own.name, own.rule])
    if (own && rules?.some((rule) => rule.rules.rateLimit && partly(rule)))
      unsure.push([own.name, own.rule])
    return own ? [...paths, [own.name, own.rule]] : paths
  }
  const all = new Map<string, Named[]>()
  if (page) {
    all.set('GET', ofTarget('page'))
    if (page.action) all.set('POST', ofTarget(ACTION))
  } else {
    for (const method of ENDPOINT_METHODS)
      if (endpoint?.[method] !== undefined) all.set(method, ofTarget(method))
    all.set('', ofTarget(''))
  }
  return { all, unsure }
}

/** Whether the program can count by `rule` as the JavaScript does. */
const isCountable = ({ limit, key = RATE_LIMIT_KEY }: RateLimitRule): boolean =>
  key !== 'session' && Number.isInteger(limit) && limit < DUORYN_LIMIT_MOST - 1

/**
 * The limits that the program counts. One count has one place, so a limit that some route leaves to the JavaScript is
 * counted there for all, with the others of those routes.
 */
export function limitsOf(
  config: ResolvedConfig,
  routes: readonly RouteDef[],
  options: AppOptions,
): ServedLimits | undefined {
  const { kv } = config.app.data ?? {}
  const elsewhere =
    config.backend.runtime !== 'duoryn' ||
    (kv?.driver ?? KV_DRIVER) !== KV_DRIVER ||
    ownDrivers(config.hooksFile)('kv') ||
    options.api?.version !== undefined
  if (elsewhere) return undefined
  const found = routes.map((route) => ({ route, ...limitsOfRoute(route, options) }))
  const namesOf = ({ all }: { all: ByMethod }): Named[] => [...all.values()].flat()
  const left = new Set<string>()
  for (const one of found) for (const [name] of one.unsure) left.add(name)
  for (const [name, rule] of found.flatMap(namesOf)) if (!isCountable(rule)) left.add(name)
  for (let before = -1; before !== left.size; ) {
    before = left.size
    for (const one of found) {
      const names = namesOf(one).map(([name]) => name)
      if (names.some((name) => left.has(name))) for (const name of names) left.add(name)
    }
  }
  const kept = found.filter((one) => {
    const names = namesOf(one)
    return names.length && !names.some(([name]) => left.has(name))
  })
  if (!kept.length) return undefined
  const { trustProxy, forwardedHeaders } = config.server
  return {
    routes: new Map(kept.map(({ route, all }) => [route.pattern, all])),
    trust: {
      ...(trustProxy === undefined ? {} : { trustProxy }),
      ...(forwardedHeaders === undefined ? {} : { forwardedHeaders }),
    },
  }
}

const limitCode = ([name, rule]: Named): string => {
  const window = Math.max(1, Math.floor(rule.window))
  const bits = Math.min(Math.max(Math.floor(rule.ipv6Prefix ?? RATE_LIMIT_IPV6_PREFIX), 0), 128)
  return `Limit { name: ${text(name)}, most: ${rule.limit}, window: ${window}, each: ${(rule.key ?? RATE_LIMIT_KEY) !== 'global'}, bits: ${bits} }`
}

/** Which address a proxy gives, for the main of the program. */
export function trustCode({ trustProxy = false, forwardedHeaders }: Trusted): string {
  const hops = trustProxy === true ? -1 : Number(trustProxy)
  return `private const TRUST: Trust = Trust { hops: ${hops}, standard: ${forwardedHeaders === 'forwarded'} }\n`
}

/** The limits of each of the routes `sorted`, for the main of the program. */
export function limitsCode({ routes }: ServedLimits, sorted: readonly string[]): string {
  const lists: string[] = []
  const placeOf = (limits: readonly Named[]): number => {
    const code = `[${limits.map(limitCode).join(', ')}]`
    if (!lists.includes(code)) lists.push(code)
    return lists.indexOf(code)
  }
  const cases = sorted.flatMap((pattern, i) => {
    const all = routes.get(pattern)
    if (!all) return []
    const methods = [...all].filter(([method]) => method)
    const other = all.get('')
    const rest = other?.length ? placeOf(other) : -1
    const known = methods.map(
      ([method, limits]) =>
        `${method === 'GET' ? '"GET", "HEAD"' : text(method)} { ${limits.length ? placeOf(limits) : -1} }`,
    )
    return [`${i} { match method { ${known.join(' ')} else { ${rest} } } }`]
  })
  return `/// The limits of the app, and those of a route.
private const LIMITED: List<List<Limit>> = [${lists.join(', ')}]
private fn limitsFor(route: Int, method: Text) -> Int { return match route { ${cases.join(' ')} else { -1 } } }
private fn countedFor(route: Int, method: Text) -> Counted uses clock, net, workspace {
    let place = limitsFor(route, method)
    return if place < 0 { notCounted() } else { counted(LIMITED[place], TRUST) }
}
`
}
