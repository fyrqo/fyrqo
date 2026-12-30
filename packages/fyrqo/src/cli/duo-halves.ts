/** A page and an endpoint at one address, in a server in Duoryn: two routes, and each request is for one of them. */
import { SEARCH_OF } from '#compiler/duoryn'
import type { RouteDef } from '#router'
import type { ServedRoute } from './duo-routes.ts'

/** One of the two. */
export interface Half {
  readonly of: 'page' | 'endpoint'
  /** It has a `search` of its own. */
  readonly searches: boolean
}

/** What decides between the two, as `answered` of `server/handler.ts` does. */
export interface Shared {
  /** The endpoint answers GET, so `Accept` decides who does. */
  readonly get: boolean
  /** A form goes to the action of the page. */
  readonly post: boolean
}

/** The two routes of a page and an endpoint at one address, or `route` itself where these can't stand `apart`. */
export function halvesOf(
  route: RouteDef,
  apart: boolean,
): { route: RouteDef; half?: Half; why?: string }[] {
  const { page, endpoint, ...rest } = route
  if (!page || !endpoint || !apart) return [{ route }]
  const searches = endpoint.search !== undefined
  return [
    { route: { ...rest, page }, half: { of: 'page', searches: page.search !== undefined } },
    {
      route: { ...rest, endpoint },
      half: { of: 'endpoint', searches },
      // The build has one schema for the query of an address.
      ...(searches && page.search !== undefined && { why: 'it and the page each have a `search`' }),
    },
  ]
}

/** The addresses that have both, by their pattern. */
export const sharedBy = (routes: readonly RouteDef[]): Map<string, Shared> =>
  new Map(
    routes.flatMap(({ pattern, page, endpoint }) =>
      page && endpoint
        ? [[pattern, { get: !!endpoint.GET, post: !!page.action && !endpoint.POST }] as const]
        : [],
    ),
  )

/** What the build calls the addresses that no route has. */
export const NOWHERE = 'addresses without a route'

/** What the build calls a route when it says who answers. */
export const nameOf = ({ pattern, half }: Pick<ServedRoute, 'pattern' | 'half'>): string =>
  half?.of === 'endpoint' ? `${pattern} (the endpoint)` : pattern

/** Whether `pattern` is that of a route, and not the name of an error page. */
export const isRoute = (pattern: string): boolean => pattern.startsWith('/')

/** What the program has under one number. */
export interface Place {
  readonly pattern: string
  /** `undefined`: the JavaScript answers. */
  readonly route: ServedRoute | undefined
}

/** The numbers of the program: those of the addresses `sorted`, then one for each endpoint that shares one with a page, and those of errors. */
export function placesIn(
  sorted: readonly string[],
  routes: readonly ServedRoute[],
  shared: ReadonlyMap<string, Shared>,
): Place[] {
  const isSecond = ({ half }: ServedRoute): boolean => half?.of === 'endpoint'
  const place = (pattern: string, second: boolean): Place => ({
    pattern,
    route: routes.find((one) => one.pattern === pattern && isSecond(one) === second),
  })
  return [
    ...sorted.map((pattern) => place(pattern, false)),
    ...sorted.filter((pattern) => shared.has(pattern)).map((pattern) => place(pattern, true)),
    ...routes.filter(({ failure }) => failure).map((route) => ({ pattern: route.pattern, route })),
  ]
}

/** The schemas of the query of `route` among those of the app, which are by pattern. */
export const searchOf = (
  operations: Readonly<Record<string, unknown>>,
  route: ServedRoute | undefined,
): unknown =>
  route && route.half?.searches !== false ? operations[`${SEARCH_OF} ${route.pattern}`] : undefined

/** Why `route` can't be checked in Duoryn. `why`: the reasons by operation, `POST /users`. */
export function uncheckedOf(
  why: ReadonlyMap<string, string>,
  route: ServedRoute,
): string | undefined {
  for (const [name, reason] of why) {
    const at = name.indexOf(' ')
    if (name.slice(at + 1) !== route.pattern) continue
    const [method, { half }] = [name.slice(0, at), route]
    const isOther =
      method === SEARCH_OF
        ? half?.searches === false
        : half !== undefined && (method === 'ACTION') !== (half.of === 'page')
    if (!isOther) return reason
  }
  return undefined
}

/** The number of the route that answers at an address, and the answers of two that `Accept` decides between. */
export function halvesCode(sorted: readonly string[], shared: ReadonlyMap<string, Shared>): string {
  if (!shared.size) return ''
  const both = sorted.flatMap((pattern, i) => {
    const said = shared.get(pattern)
    return said ? [{ i, ...said }] : []
  })
  const chosen = both.map(({ i, get, post }, n) => {
    const shown = get ? 'requestHeader("accept").contains("text/html")' : 'true'
    const sent = post ? 'method == "POST"' : 'false'
    const isPage = `if method == "GET" || method == "HEAD" { ${shown} } else { ${sent} }`
    return `${i} { if ${isPage} { ${i} } else { ${sorted.length + n} } }`
  })
  const asked = both.flatMap(({ i, get }, n) => (get ? [i, sorted.length + n] : []))
  return `/// Who answers at an address with a page and an endpoint: the number of the page is that of the address.
private fn halfOf(place: Int, method: Text) -> Int uses net { return match place { ${chosen.join(' ')} else { place } } }

/// The answer where \`Accept\` has decided, which caches have to know.
private fn negotiated(route: Int, method: Text, answer: Answer) -> Answer {
    return if (method == "GET" || method == "HEAD") && [${asked.join(', ') || '-1'}].contains(route) { variedOnAccept(answer) } else { answer }
}
`
}

/** Whether a request may be a repeat of one with the same `Idempotency-Key`, whose answer the JavaScript keeps. */
export function keyedCode(places: readonly Place[]): string {
  const keyed = places.flatMap(({ route }, i) => (route?.keyed ? [i] : []))
  return keyed.length
    ? `/// Whether the JavaScript may have the answer already: it keeps those to requests with a key.
private fn isRepeated(route: Int, method: Text) -> Bool uses net {
    return [${keyed.join(', ')}].contains(route) && method != "GET" && method != "HEAD" && requestHeaders("idempotency-key").len > 0
}
`
    : ''
}
