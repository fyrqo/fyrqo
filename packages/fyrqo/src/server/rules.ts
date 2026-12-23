/**
 * Route rules on the TS server (RFC 0019 §7): what a request's route and path say about its cache, rate limit,
 * headers, CORS, body limit, timeout and response cache. The route's levels (layouts, the route, the method) are
 * merged once per route and target; the config's path rules go under them per request, as on the Rust runtime
 * (crates/fyrqo/src/rules.rs).
 */
import { pathCovers } from '#config/paths'
import type { RouteDef } from '#router'
import {
  ACTION,
  mergeRules,
  NO_RULES,
  overlay,
  type ResolvedRules,
  routeLevels,
} from '#router/rules'
import type * as Spec from '#spec'
import { error } from './responses.ts'

/** What has rules of its own: a route, or a folder, whose layouts give a page in it theirs. */
export type Ruled = Pick<RouteDef, 'id' | 'layouts' | 'ruleLayouts' | 'page' | 'endpoint'> & {
  layoutIds?: readonly string[] | undefined
}
/**
 * The rules of the requests an app answers: for `route`'s page (`'page'`) or one method of its endpoint, at `path` (and
 * at `versioned`, the path of the version that answers it); `route` `null`: the path's alone.
 */
export type RulesOf = (
  route: Ruled | null,
  target: string,
  path: string,
  versioned?: string,
) => ResolvedRules

/**
 * What answers a request to `route`: its page (its `action` for a POST), or the method of its endpoint (`HEAD` is
 * `GET`'s).
 */
export function targetOf(route: RouteDef, method: string, wantsPage: boolean): string {
  if (!route.endpoint || wantsPage) return method === 'POST' && route.page?.action ? ACTION : 'page'
  return method === 'HEAD' ? 'GET' : method
}

/**
 * The rules of an app's requests: `backend.cors` first, then the config's path rules that match, then the route's
 * own. Each route's are merged and checked once (a CORS setting browsers would refuse fails its first request);
 * `checkCors` is the `cors()` plugin's, none without it.
 */
export function rulesOf(options: {
  rules?: Spec.RulesByPath[] | undefined
  cors?: Spec.CorsOptions | false | undefined
  checkCors?: ((cors: Spec.CorsOptions) => void) | undefined
}): RulesOf {
  const paths = options.rules ?? []
  const checkCors = options.checkCors ?? (() => {})
  for (const p of paths) if (p.rules.cors) checkCors(p.rules.cors)
  const base: ResolvedRules = options.cors
    ? { off: [], from: { cors: 'backend.cors' }, cors: options.cors }
    : NO_RULES
  const merged = new WeakMap<Ruled, Map<string, ResolvedRules>>()
  const own = (route: Ruled, target: string): ResolvedRules => {
    let byTarget = merged.get(route)
    if (!byTarget) {
      byTarget = new Map()
      merged.set(route, byTarget)
    }
    let rules = byTarget.get(target)
    if (!rules) {
      rules = mergeRules(routeLevels(route, target))
      if (rules.cors) checkCors(rules.cors)
      byTarget.set(target, rules)
    }
    return rules
  }
  return (route, target, path, versioned) => {
    let out = base
    for (const p of paths) if (pathCovers(p.path, path, versioned)) out = overlay(out, p.rules)
    if (!route) return out
    const mine = own(route, target)
    return Object.keys(mine.from).length === 0 ? out : overlay(out, mine)
  }
}

/** The 413 for a body over `bodyLimit`. */
const tooLarge = (): Response =>
  new Response('Payload Too Large', {
    status: 413,
    headers: { 'content-type': 'text/plain; charset=utf-8', connection: 'close' },
  })

/**
 * `bodyLimit`: the request as it may go on (`Content-Length` within the limit, or a body without one read here
 * whole, up to the limit), or the 413 for one over it.
 */
export async function limitBody(request: Request, limit: number): Promise<Request | Response> {
  if (!request.body) return request
  const length = request.headers.get('content-length')
  if (length !== null) return Number(length) > limit ? tooLarge() : request
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return tooLarge()
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    body.set(c, at)
    at += c.byteLength
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    body,
  })
}

/** `answer`, or `late()` when it takes more than `ms` (`timeout`); the work goes on, its answer unused. */
export async function within<T>(
  answer: Promise<T>,
  ms: number,
  late: () => T | Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ms)
  })
  try {
    const first = await Promise.race([answer, expired])
    return first === 'late' ? await late() : first
  } finally {
    clearTimeout(timer)
  }
}

/** The route's own `headers` as one more header rule, after the config's: it wins for the headers it names. */
export function routeHeaderRules(
  rules: readonly Spec.HeaderRule[],
  own: Spec.RouteRules | undefined,
): readonly Spec.HeaderRule[] {
  const h = own?.headers
  const set = h?.set ?? {}
  const remove = h?.remove ?? []
  if (Object.keys(set).length === 0 && remove.length === 0) return rules
  return [...rules, { path: '/*', set, remove }]
}

/** Turn native request JSON syntax failures into client errors without catching an app's own SyntaxError. */
export function jsonInput(request: Request): void {
  if (
    request.method === 'GET' ||
    request.method === 'HEAD' ||
    !/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(
      request.headers.get('content-type') ?? '',
    ) ||
    !Object.isExtensible(request)
  )
    return
  const parse = request.json
  Object.defineProperty(request, 'json', {
    configurable: true,
    writable: true,
    async value(this: Request): Promise<unknown> {
      try {
        return await parse.call(this)
      } catch (e) {
        if (e instanceof SyntaxError) throw error(400, 'Invalid JSON')
        throw e
      }
    },
  })
}
