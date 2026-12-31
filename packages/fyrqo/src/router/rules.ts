/**
 * Route rules (RFC 0019 §7): one set of keys (`cache`, `rateLimit`, `headers`, `cors`, `bodyLimit`, `timeout`,
 * `revalidate`, `prerender`, and each listed plugin's own, RFC 0031) at four levels. `rules` in the config by path,
 * `export const rules` in a `+layout` (for everything below it), a `+page` or a `+server`, and `rules` in one method's
 * `route({ … })` (a page's `action` for a POST to it). The levels apply in that order and the most specific wins per
 * key; `null` turns a key off at any level. What a handler sets on its response still wins over all of them.
 *
 * Both runtimes take the levels resolved here: the TS server from the route modules, the Rust runtime from the build
 * (`RouteRuleSet`), so neither works precedence out on its own. The config's path rules match the request's path,
 * so they go under a route's rules per request (`overlay`), the same on both.
 */
import { duration } from '#config/duration'
import { headerValue } from '#config/headers'
import { pathMatches } from '#config/paths'
import type * as Spec from '#spec'
import type { PluginRules } from './plugins.ts'
import {
  type CacheHeader,
  cacheControlOf,
  cacheHeaderOf,
  type Prerender,
  type Revalidate,
  revalidateOf,
} from './render-options.ts'
import type { RateLimit } from './types.ts'

export type { RateLimit }

/**
 * The rules of a path, a layout, a route or a method: the built-in keys, and each installed plugin's own key (RFC 0031
 * §1, typed by `fyrqo sync`). `null` turns a key off.
 */
export type Rules = [keyof PluginRules] extends [never] ? BuiltinRules : BuiltinRules & PluginRules

/**
 * The rules of a path in the config. The app's plugins are read from the config itself, so its own type can't name
 * them: `defineConfig` knows the keys of the plugins it lists, and the build refuses a key no plugin has.
 */
export type ConfigRules = BuiltinRules & { [plugin: string]: unknown }

/** The built-in rule keys. */
export interface BuiltinRules {
  /** `Cache-Control` when the handler sets none: a string, the directives as an object, or `false` (`no-store`). */
  cache?: CacheHeader | null
  /** `limit` requests per `window` seconds, per `key`: past it, a 429 before anything of the route runs. */
  rateLimit?: RateLimit | null
  /** Response headers by name; `null` removes one. Merged by name across the levels; `headers: null` drops theirs. */
  headers?: Record<string, string | null> | null
  /** Cross-origin access, in place of `backend.cors`; `false`: none. */
  cors?: Spec.CorsOptions | false | null
  /** Largest request body, in bytes: a 413 above it. */
  bodyLimit?: number | null
  /** Milliseconds (or `'30s'`) the route may take to answer: a 504 past it. */
  timeout?: number | string | null
  /** Keep the answer in the response cache and refresh it (`export const revalidate`). */
  revalidate?: Revalidate | null
  /** Render once, at build time (`export const prerender`). */
  prerender?: Prerender | null
}

/** The keys of `Rules`, in the order `fyrqo routes` shows them. */
export const RULE_KEYS = [
  'cache',
  'rateLimit',
  'headers',
  'cors',
  'bodyLimit',
  'timeout',
  'revalidate',
  'prerender',
] as const

export type RuleKey = (typeof RULE_KEYS)[number]

/** One level: its rules, and where they come from (`/api/**`, `admin/+layout`, `users/+server POST`). */
export interface RuleLevel {
  from: string
  rules: Rules | undefined
}

/** What a module exports that the rules stand for: `rules`, and the shorthands of its keys. */
export interface RuleExports {
  /** A page's `action`: a POST to the page is a target of its own (`'action'`). */
  action?: unknown
  rules?: Rules
  cache?: CacheHeader
  rateLimit?: RateLimit
  revalidate?: Revalidate
  prerender?: Prerender
}

const isKey = (k: string): k is RuleKey => RULE_KEYS.some((r) => r === k)
/** A plugin's name, as `definePlugin` takes it: the shape of its key in `rules`. */
export const PLUGIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A module's rules: `export const cache`, `rateLimit`, `revalidate` and `prerender`, then `rules` (which wins). */
export function moduleRules(mod: RuleExports | undefined): Rules | undefined {
  if (!mod) return undefined
  const out: Rules = {}
  if (mod.cache !== undefined) out.cache = mod.cache
  if (mod.rateLimit !== undefined) out.rateLimit = mod.rateLimit
  if (mod.revalidate !== undefined) out.revalidate = mod.revalidate
  if (mod.prerender !== undefined) out.prerender = mod.prerender
  const own = mod.rules
  return own ? { ...out, ...own } : Object.keys(out).length > 0 ? out : undefined
}

/**
 * `rules` read from an untyped value (a literal the Rust build read, the config): the rules, or why not. A key that is
 * not a built-in one is a plugin's (RFC 0031), kept as written: with `plugins` (the listed plugins' names), one that
 * names none of them is refused too.
 */
export function parseRules(v: unknown, where: string, plugins?: readonly string[]): Rules {
  if (!isRecord(v)) throw new Error(`${where}: \`rules\` is an object of route rules`)
  const out: Rules = {}
  const fail = (key: string, want: string): never => {
    throw new Error(`${where}: \`rules.${key}\` is ${want}`)
  }
  for (const [key, value] of Object.entries(v)) {
    if (!isKey(key)) {
      if (!PLUGIN_NAME.test(key) || (plugins && !plugins.includes(key)))
        throw new Error(
          `${where}: \`rules.${key}\` is not a rule (${[...RULE_KEYS, ...(plugins ?? [])].join(', ')})`,
        )
      // A plugin's value: its own schema checks it.
      if (value !== undefined) Reflect.set(out, key, value)
      continue
    }
    if (value === undefined) continue
    if (value === null) {
      out[key] = null
      continue
    }
    switch (key) {
      case 'cache': {
        const cache = cacheHeaderOf(value)
        out.cache =
          cache === undefined
            ? fail(key, 'a string, `false` or `{ public: true, maxAge: 60 }`')
            : cache
        break
      }
      case 'rateLimit': {
        const ok =
          isRecord(value) &&
          typeof value.limit === 'number' &&
          typeof value.window === 'number' &&
          // Not `NaN`, from a variable that is not set: no count ever comes to it.
          value.limit >= 0 &&
          value.window > 0 &&
          (value.key === undefined || ['ip', 'session', 'global'].includes(String(value.key)))
        if (!ok) fail(key, '`{ limit, window, key? }` (`key`: ip, session or global)')
        out.rateLimit = rateLimitOf(value)
        break
      }
      case 'headers':
        out.headers =
          headersOf(value) ??
          fail(key, 'header values by name, each one line of Latin-1 text (`null` removes one)')
        break
      case 'cors':
        if (value !== false && !(isRecord(value) && Array.isArray(value.origins)))
          fail(key, '`false` or `{ origins, … }`')
        out.cors = corsOf(value)
        break
      case 'bodyLimit':
        out.bodyLimit =
          typeof value === 'number' && value >= 0 ? value : fail(key, 'a number of bytes')
        break
      case 'timeout':
        out.timeout =
          typeof value === 'number' || typeof value === 'string'
            ? value
            : fail(key, "milliseconds or `'30s'`")
        break
      case 'revalidate': {
        const r = revalidateOf(value)
        out.revalidate = r ?? fail(key, 'seconds or `{ after, every, stale, tags, query }`')
        break
      }
      case 'prerender':
        out.prerender = value === true || value === false ? value : fail(key, '`true` or `false`')
        break
    }
  }
  return out
}

/** The parts of a checked `rateLimit` literal. */
function rateLimitOf(v: unknown): RateLimit | null {
  if (!isRecord(v) || typeof v.limit !== 'number' || typeof v.window !== 'number') return null
  const key = v.key
  return {
    limit: v.limit,
    window: v.window,
    ...(key === 'ip' || key === 'session' || key === 'global' ? { key } : {}),
  }
}

/** The headers of a rule as answers have them, or nothing when one of them can't be sent. */
function headersOf(v: unknown): Record<string, string | null> | undefined {
  if (!isRecord(v)) return undefined
  const out: Record<string, string | null> = {}
  for (const [name, h] of Object.entries(v)) {
    const sent = typeof h === 'string' ? headerValue(name, h) : h
    if (typeof sent !== 'string' && sent !== null) return undefined
    out[name] = sent
  }
  return out
}

function corsOf(v: unknown): Spec.CorsOptions | false | null {
  if (v === false) return false
  if (!isRecord(v) || !Array.isArray(v.origins)) return null
  const strings = (x: unknown): string[] | undefined =>
    Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : undefined
  const methods = strings(v.methods)
  const headers = strings(v.headers)
  const expose = strings(v.exposeHeaders)
  return {
    origins: strings(v.origins) ?? [],
    ...(typeof v.originsEnv === 'string' ? { originsEnv: v.originsEnv } : {}),
    credentials: v.credentials === true,
    ...(methods ? { methods } : {}),
    ...(headers ? { headers } : {}),
    ...(expose ? { exposeHeaders: expose } : {}),
    ...(typeof v.maxAge === 'number' ? { maxAge: v.maxAge } : {}),
  }
}

/** `revalidate` as the runtimes take it. */
function revalidateSpec(r: Revalidate): Spec.RuleRevalidate {
  const o = typeof r === 'number' ? { after: r } : r
  return {
    ...(o.after === undefined ? {} : { after: o.after }),
    ...(o.every === undefined ? {} : { every: o.every }),
    ...(o.stale === undefined ? {} : { stale: o.stale }),
    tags: [...(o.tags ?? [])],
    ...(o.query === undefined ? {} : { query: [...o.query] }),
  }
}

/** Rules as `resolveLevel`, `overlay` and `mergeRules` give them: `off` and `from` always there. */
export type ResolvedRules = Spec.RouteRules & { off: string[]; from: Record<string, string> }

/** No rules: what a route without any has. */
export const NO_RULES: ResolvedRules = Object.freeze({ off: [], from: {} })

/** One level as the runtimes take it: every key resolved to its value, or listed in `off`. */
export function resolveLevel(rules: Rules | undefined, from: string): ResolvedRules {
  const out: ResolvedRules = { off: [], from: {} }
  for (const key of RULE_KEYS) {
    const value = rules?.[key]
    if (value === undefined) continue
    out.from[key] = from
    if (value === null) {
      out.off.push(key)
      continue
    }
    switch (key) {
      case 'cache': {
        const cache = cacheControlOf(rules?.cache ?? undefined)
        if (cache !== undefined) out.cache = cache
        break
      }
      case 'rateLimit':
        if (rules?.rateLimit) out.rateLimit = { name: from, rule: { ...rules.rateLimit } }
        break
      case 'headers': {
        const set: Record<string, string> = {}
        const remove: string[] = []
        for (const [name, h] of Object.entries(rules?.headers ?? {}))
          if (h === null) remove.push(name)
          else set[name] = h
        out.headers = { set, remove }
        break
      }
      case 'cors':
        if (rules?.cors !== undefined && rules.cors !== null) out.cors = rules.cors
        break
      case 'bodyLimit':
        if (typeof rules?.bodyLimit === 'number') out.bodyLimit = Math.floor(rules.bodyLimit)
        break
      case 'timeout':
        if (rules?.timeout !== undefined && rules.timeout !== null)
          out.timeout = Math.floor(duration(rules.timeout, `rules.timeout (${from})`))
        break
      case 'revalidate':
        if (rules?.revalidate !== undefined && rules.revalidate !== null)
          out.revalidate = revalidateSpec(rules.revalidate)
        break
      case 'prerender':
        if (rules?.prerender !== undefined && rules.prerender !== null)
          out.prerender = rules.prerender !== false
        break
    }
  }
  // The plugins' keys (RFC 0031) as written: `null` is a value of theirs too (their hooks off).
  for (const [key, value] of Object.entries(rules ?? {}))
    if (!isKey(key) && value !== undefined) {
      out.plugins = { ...out.plugins, [key]: value }
      out.from[key] = from
    }
  return out
}

/** The headers of `next` over those of `base`, by name: a later set or removal of a name wins. */
function mergeHeaders(
  base: Spec.RuleHeaders | undefined,
  next: Spec.RuleHeaders,
): Spec.RuleHeaders {
  const lower = (names: Iterable<string>) => new Set([...names].map((n) => n.toLowerCase()))
  const named = lower([...Object.keys(next.set ?? {}), ...(next.remove ?? [])])
  const set: Record<string, string> = {}
  for (const [k, v] of Object.entries(base?.set ?? {})) if (!named.has(k.toLowerCase())) set[k] = v
  Object.assign(set, next.set)
  const remove = (base?.remove ?? []).filter((n) => !named.has(n.toLowerCase()))
  remove.push(...(next.remove ?? []))
  return { set, remove }
}

/**
 * `next` over `base`: each key `next` sets replaces `base`'s, each it turns off (`off`) drops it, and headers merge by
 * name. What the Rust runtime does with a request's path rules and its route's (crates/fyrqo/src/rules.rs).
 */
export function overlay(base: ResolvedRules, next: Spec.RouteRules): ResolvedRules {
  const out: ResolvedRules = { ...base, off: [...base.off], from: { ...base.from } }
  for (const key of RULE_KEYS) {
    const from = next.from?.[key]
    if (from === undefined) continue
    out.from[key] = from
    const off = next.off?.includes(key) === true
    if (off) {
      delete out[key]
      if (!out.off.includes(key)) out.off.push(key)
      continue
    }
    out.off = out.off.filter((k) => k !== key)
    if (key === 'headers') {
      const h = next.headers
      if (h) out.headers = mergeHeaders(out.headers, h)
    } else setKey(out, next, key)
  }
  // The plugins' keys: the last level that sets one wins it.
  for (const [key, value] of Object.entries(next.plugins ?? {})) {
    out.plugins = { ...out.plugins, [key]: value }
    const from = next.from?.[key]
    if (from !== undefined) out.from[key] = from
  }
  return out
}

/** Copies one key's value from `next` to `out` (one key at a time keeps each value's type). */
function setKey(out: ResolvedRules, next: Spec.RouteRules, key: Exclude<RuleKey, 'headers'>): void {
  switch (key) {
    case 'cache':
      if (next.cache !== undefined) out.cache = next.cache
      return
    case 'rateLimit':
      if (next.rateLimit !== undefined) out.rateLimit = next.rateLimit
      return
    case 'cors':
      if (next.cors !== undefined) out.cors = next.cors
      return
    case 'bodyLimit':
      if (next.bodyLimit !== undefined) out.bodyLimit = next.bodyLimit
      return
    case 'timeout':
      if (next.timeout !== undefined) out.timeout = next.timeout
      return
    case 'revalidate':
      if (next.revalidate !== undefined) out.revalidate = next.revalidate
      return
    case 'prerender':
      if (next.prerender !== undefined) out.prerender = next.prerender
      return
  }
}

/** The levels merged in order: the last one that sets (or turns off) a key wins it. */
export function mergeRules(levels: readonly RuleLevel[]): ResolvedRules {
  return levels.reduce<ResolvedRules>(
    (acc, level) => (level.rules ? overlay(acc, resolveLevel(level.rules, level.from)) : acc),
    NO_RULES,
  )
}

/**
 * Where a route's own rules come from, as a rate limit's count is named: the route's id for its `+page` and its
 * `+server` (as `export const rateLimit` always was), the id and the method for one method, a layout's file.
 */
export const ruleSource = {
  page: (routeId: string): string => routeId,
  endpoint: (routeId: string): string => routeId,
  method: (routeId: string, method: string): string => `${routeId} ${method}`,
  /** A layout by its file under the routes folder, without the extension (`admin/+layout`). */
  layout: (file: string): string => file.replace(/\.[jt]sx?$/, ''),
}

/** `rules` of a `route({ … })` handler: on the spec it carries for the document (`handler.openapi.rules`). */
export function methodRules(handler: unknown): Rules | undefined {
  if (typeof handler !== 'function') return undefined
  const spec: unknown = Reflect.get(handler, 'openapi')
  const rules: unknown = isRecord(spec) ? spec.rules : undefined
  return rules === undefined ? undefined : parseRules(rules, 'route({ rules })')
}

/** The levels of a route's rules for its page or one method of its endpoint: layouts outside in, then its own. */
export function routeLevels(
  route: {
    id: string
    layouts: readonly { rules?: Rules }[]
    ruleLayouts?: readonly { rules?: Rules }[]
    layoutIds?: readonly string[] | undefined
    page?: RuleExports
    endpoint?: RuleExports
  },
  target: 'page' | string,
  /** A method's own rules; by default its `route({ rules })`, read from the handler (the page's `action`'s). */
  method: (target: string) => Rules | undefined = (m) => {
    const of = m === ACTION ? route.page : route.endpoint
    return methodRules(of && Reflect.get(of, m))
  },
): RuleLevel[] {
  const levels: RuleLevel[] = (route.ruleLayouts ?? route.layouts).map((l, i) => ({
    from: route.layoutIds?.[i] ?? `${route.id}#layout${i}`,
    rules: l.rules,
  }))
  if (target === 'page' || target === ACTION) {
    levels.push({ from: ruleSource.page(route.id), rules: moduleRules(route.page) })
    // A POST to the page: its `action`'s own `route({ rules })` over the page's.
    if (target === ACTION)
      levels.push({ from: ruleSource.method(route.id, 'POST'), rules: method(target) })
    return levels
  }
  levels.push({ from: ruleSource.endpoint(route.id), rules: moduleRules(route.endpoint) })
  levels.push({ from: ruleSource.method(route.id, target), rules: method(target) })
  return levels
}

/**
 * The config's `rules` as the runtimes take them: in order, without headers (those are in the header rules). A key
 * that is not a built-in one must name a listed plugin (`plugins`).
 */
export function pathRules(
  config: Record<string, Rules> | undefined,
  plugins: readonly string[] = [],
): Spec.RulesByPath[] {
  return Object.entries(config ?? {}).flatMap(([path, rules]) => {
    const { headers: _, ...rest } = parseRules(rules, `rules['${path}']`, plugins)
    const resolved = resolveLevel(rest, path)
    return Object.keys(resolved.from).length > 0 ? [{ path, rules: resolved }] : []
  })
}

/**
 * A route's rules as the build sees them (prerendering, checks, `fyrqo routes`, the OpenAPI document): the config's
 * path rules that match its pattern, then its own levels. A request's path decides per request on the servers.
 */
export function buildRules(
  route: Parameters<typeof routeLevels>[0] & { pattern: string },
  target: 'page' | string,
  paths: readonly Spec.RulesByPath[] | undefined,
  method?: Parameters<typeof routeLevels>[2],
): ResolvedRules {
  let out: ResolvedRules = NO_RULES
  for (const p of paths ?? []) if (pathMatches(p.path, route.pattern)) out = overlay(out, p.rules)
  return overlay(out, mergeRules(routeLevels(route, target, method)))
}

/** The `revalidate.query` lists an app's rules hold: what its cached copies can be counted by. */
export function queryLists(
  routes: readonly Parameters<typeof routeLevels>[0][],
  paths: readonly Spec.RulesByPath[] = [],
): (readonly string[])[] {
  const own = routes.flatMap((route) =>
    ['page', 'GET'].map((target) => mergeRules(routeLevels(route, target))),
  )
  return [...paths.map((p) => p.rules), ...own].flatMap((rules) =>
    rules.revalidate?.query ? [rules.revalidate.query] : [],
  )
}

/** The target of a POST to a page (its `action`): the page's rules, then the action's own `route({ rules })`. */
export const ACTION = 'action'

/** The methods an endpoint (`+server.ts`) exports a handler for. */
export const ENDPOINT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

/** What a route answers: `'page'` for its page, `'action'` for a POST to it, and its endpoint's methods. */
export function routeTargets(route: { page?: object; endpoint?: object }): string[] {
  const methods = ENDPOINT_METHODS.filter(
    (m) => route.endpoint !== undefined && Reflect.get(route.endpoint, m) !== undefined,
  )
  const action = route.page !== undefined && Reflect.get(route.page, 'action') !== undefined
  return [...(route.page ? ['page'] : []), ...(action ? [ACTION] : []), ...methods]
}

/** A layout's rules are named by its file under the routes folder, without the extension (`admin/+layout`). */
export function layoutSource(routesDir: string, file: string): string {
  const slash = (p: string) => p.split('\\').join('/')
  const dir = slash(routesDir).replace(/\/+$/, '')
  const f = slash(file)
  return ruleSource.layout(f.startsWith(`${dir}/`) ? f.slice(dir.length + 1) : f)
}

/** What a route file says of the rules, read without running it (the Rust build, `fyrqo routes`). */
export interface FileRules {
  exports: RuleExports
  /** The endpoint's methods (a page's `action`), each with its own `route({ rules })`. */
  methods: Record<string, Rules | undefined>
}

/** A route as its rules see it, from its files: its layouts (named by file), page, endpoint and methods. */
export function fileRoute(
  r: {
    id: string
    pattern: string
    page?: string
    endpoint?: string
    layouts: readonly string[]
    ruleLayouts?: readonly string[]
  },
  routesDir: string,
  read: (file: string) => FileRules,
): {
  route: Parameters<typeof buildRules>[0]
  method: (target: string) => Rules | undefined
} {
  const endpoint = r.endpoint ? read(r.endpoint) : undefined
  const page = r.page ? read(r.page) : undefined
  const methods = Object.fromEntries(Object.keys(endpoint?.methods ?? {}).map((m) => [m, true]))
  const action = page && ACTION in page.methods ? { action: true } : {}
  const layouts = r.ruleLayouts ?? r.layouts
  return {
    route: {
      id: r.id,
      pattern: r.pattern,
      layouts: layouts.map((f) => {
        const rules = read(f).exports.rules
        return rules ? { rules } : {}
      }),
      layoutIds: layouts.map((f) => layoutSource(routesDir, f)),
      ...(page ? { page: { ...page.exports, ...action } } : {}),
      ...(endpoint ? { endpoint: { ...endpoint.exports, ...methods } } : {}),
    },
    method: (m) => (m === ACTION ? page?.methods[m] : endpoint?.methods[m]),
  }
}

/** What a route module exports besides `rules` that is a rule. */
export const RULE_SHORTHANDS = ['cache', 'rateLimit', 'revalidate', 'prerender'] as const

/** A route module's rules have the shape of their types: a limit without its `window` would limit nothing. */
function verifyRules(mod: object, from: string, plugins: readonly string[] | undefined): void {
  // `prerender: { entries }`: the build asks for them.
  const checked = (rules: unknown): unknown =>
    isRecord(rules) && isRecord(rules.prerender) ? { ...rules, prerender: true } : rules
  const own: unknown = Reflect.get(mod, 'rules')
  const short = RULE_SHORTHANDS.map((key) => [key, Reflect.get(mod, key)] as const)
  for (const rules of [own ?? {}, Object.fromEntries(short)])
    parseRules(checked(rules), `[fyrqo] ${from}`, plugins)
}

/** A channel's limits. A function of such a name is the handler of an event. */
function verifyLimits(mod: object, from: string): void {
  const whole = (v: unknown, least: number): boolean =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= least
  for (const name of ['rateLimit', 'connections']) {
    const v: unknown = Reflect.get(mod, name)
    if (v === undefined || typeof v === 'function') continue
    const messages = name === 'rateLimit'
    const ok =
      isRecord(v) &&
      whole(v.limit, messages ? 0 : 1) &&
      (!messages || whole(v.window, 1)) &&
      (v.key === undefined || ['ip', 'session', 'global'].includes(String(v.key)))
    if (!ok)
      throw new Error(
        `[fyrqo] ${from}: \`${name}\` is \`${messages ? '{ limit: 30, window: 10 }' : '{ limit: 5 }'}\`, in whole numbers, with a \`key\` of 'ip', 'session' or 'global' if it needs one.`,
      )
  }
}

/**
 * Validate the runtime shape too, including JavaScript projects, generated route modules and values that only running
 * a module gives. `plugins`: the names of the listed plugins, where they are known.
 */
export function verifyModules(
  routes: readonly {
    id: string
    page?: object
    endpoint?: object
    layouts: readonly object[]
    ruleLayouts?: readonly object[]
  }[],
  hooks?: object,
  channels?: Record<string, object>,
  plugins?: readonly string[],
) {
  const seen = new Set<object>()
  function verify(mod: object | undefined, from: string) {
    if (!mod || seen.has(mod)) return
    seen.add(mod)
    for (const key of ['before', 'after']) {
      const list: unknown = Reflect.get(mod, key)
      if (
        list !== undefined &&
        (!Array.isArray(list) || list.some((hook: unknown) => typeof hook !== 'function'))
      )
        throw new Error(
          `[fyrqo] ${from}: export ${key} as an array of functions, for example ${key} = [check].`,
        )
    }
  }
  function verifyRoute(mod: object | undefined, from: string) {
    if (!mod || seen.has(mod)) return
    verify(mod, from)
    const guard: unknown = Reflect.get(mod, 'guard')
    if (guard !== undefined && guard !== null && typeof guard !== 'function')
      throw new Error(
        `[fyrqo] ${from}: export guard as one function. A list of checks is \`before\`.`,
      )
    verifyRules(mod, from, plugins)
  }
  verify(hooks, 'hooks')
  for (const route of routes) {
    verifyRoute(route.page, route.id + ' page')
    verifyRoute(route.endpoint, route.id + ' endpoint')
    for (const layout of route.ruleLayouts ?? route.layouts)
      verifyRoute(layout, route.id + ' layout')
  }
  if (channels)
    for (const [name, mod] of Object.entries(channels)) {
      verify(mod, 'channel ' + name)
      verifyLimits(mod, 'channel ' + name)
    }
}
