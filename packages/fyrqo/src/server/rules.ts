/**
 * Route rules on the TS server (RFC 0019 §7): what a request's route and path say about its cache, rate limit,
 * headers, CORS, body limit, timeout and response cache. The route's levels (layouts, the route, the method) are
 * merged once per route and target; the config's path rules go under them per request, as on the Rust runtime
 * (crates/fyrqo/src/rules.rs).
 */
import type { Maybe } from '#config/maybe'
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
  /** A route's own rules by target, and under them those of the path rules that match, by which do. */
  const merged = new WeakMap<Ruled, Map<string, ResolvedRules>>()
  const ofPaths = new Map<string, ResolvedRules>([['', base]])
  const kept = <K>(
    all: Map<K, ResolvedRules>,
    key: K,
    make: () => ResolvedRules,
  ): ResolvedRules => {
    let rules = all.get(key)
    if (!rules) {
      rules = make()
      all.set(key, rules)
    }
    return rules
  }
  const own = (all: Map<string, ResolvedRules>, route: Ruled, target: string): ResolvedRules =>
    kept(all, target, () => {
      const rules = mergeRules(routeLevels(route, target))
      if (rules.cors) checkCors(rules.cors)
      return rules
    })
  return (route, target, path, versioned) => {
    let matching = ''
    for (const [i, p] of paths.entries())
      if (pathCovers(p.path, path, versioned)) matching += `${i} `
    const out = kept(ofPaths, matching, () =>
      paths
        .filter((_, i) => matching.split(' ').includes(`${i}`))
        .reduce((rules, p) => overlay(rules, p.rules), base),
    )
    if (!route) return out
    let all = merged.get(route)
    if (!all) {
      all = new Map()
      merged.set(route, all)
    }
    const mine = own(all, route, target)
    if (Object.keys(mine.from).length === 0) return out
    // The same object for all requests with the same rules: what follows from them is found out once (`route-plan.ts`).
    return kept(all, `${target} ${matching}`, () => overlay(out, mine))
  }
}

/**
 * `bodyLimit`: the request as it may go on (`Content-Length` within the limit, or a body without one read here
 * whole, up to the limit), or `undefined` for one whose body is larger.
 */
export function limitBody(request: Request, limit: number): Maybe<Request | undefined> {
  if (!request.body) return request
  const length = request.headers.get('content-length')
  if (length !== null) return Number(length) > limit ? undefined : request
  return readLimited(request, request.body, limit)
}

async function readLimited(
  request: Request,
  sent: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Request | undefined> {
  const reader = sent.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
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
  answer: Maybe<T>,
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

/** What a visitor sent that is no form, whatever its type says. */
const noForm = (request: Request): string =>
  /^multipart\/form-data\s*(?:;|$)/i.test(request.headers.get('content-type') ?? '')
    ? 'Invalid multipart form'
    : 'Expected a form'

/**
 * A body that `request.json()` or `request.formData()` can't read is the visitor's mistake, a 400, and not one of the
 * app. An error of the app's own code stays what it is, and so does a second read of a body.
 */
export function bodyInput(request: Request): void {
  if (request.method === 'GET' || request.method === 'HEAD' || !Object.isExtensible(request)) return
  const { json, formData } = request
  const own = (value: (this: Request) => Promise<unknown>): PropertyDescriptor => ({
    configurable: true,
    writable: true,
    value,
  })
  Object.defineProperties(request, {
    json: own(async function () {
      try {
        return await json.call(this)
      } catch (e) {
        if (e instanceof SyntaxError) throw error(400, 'Invalid JSON')
        throw e
      }
    }),
    formData: own(async function () {
      const read = this.bodyUsed
      try {
        return await formData.call(this)
      } catch (e) {
        if (e instanceof TypeError && !read && !this.signal.aborted) throw error(400, noForm(this))
        throw e
      }
    }),
  })
}
