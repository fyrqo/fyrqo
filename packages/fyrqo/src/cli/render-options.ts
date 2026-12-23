import { dirname, join } from 'node:path'
import { CACHE_GUARDED, REVALIDATE_STALE } from '#config/defaults'
import { hasMethods, isRecord } from '#config/guards'
import { type HeaderRule, pathMatches, resolveHeaders } from '#config/headers'
import { firstOf } from '#config/text'
import { derivedCacheControl, type RouteDef, revalidateRule } from '#router'
import { buildRules, type ResolvedRules, routeLevels } from '#router/rules'
import type { RulesByPath } from '#spec'
import type { ResolvedConfig } from './config.ts'

/** Where the build's routes are going: a serverless host (no timers), a static host (no server). */
export interface RenderHost {
  /** `cloudflare`, `vercel`…: requests start the app, nothing keeps time between them. */
  serverless?: string
  /** adapter-static: files only. */
  static?: boolean
}

/**
 * Checks the routes' render options at build: `export const entries` moved into `prerender = { entries }` and
 * fails; what a host can't do is a warning naming the route, and the build goes on with the options as written.
 */
export function checkRenderOptions(
  routes: readonly RouteDef[],
  host: RenderHost,
  warn: (message: string) => void,
  paths?: readonly RulesByPath[],
): void {
  for (const route of routes) {
    for (const mod of [route.page, route.endpoint]) {
      if (mod && 'entries' in mod)
        throw new Error(
          `[fyrqo] ${route.pattern}: \`export const entries\` is gone. Write \`export const prerender = { entries: () => [...] }\`.`,
        )
    }
    const endpoint = route.endpoint
    if (endpoint && !endpoint.GET)
      for (const name of ['prerender', 'revalidate'] as const)
        if (endpoint[name] !== undefined)
          warn(
            `[fyrqo] ${route.pattern}: \`${name}\` applies to GET answers, and this endpoint has no GET.`,
          )
    for (const target of [route.page ? 'page' : '', endpoint?.GET ? 'GET' : ''].filter(Boolean)) {
      // The route's rules: `export const revalidate`, a layout's or the config's `rules`.
      const revalidate = buildRules(route, target, paths).revalidate
      if (revalidate === undefined) continue
      const every = revalidate.every
      if (every !== undefined && host.serverless)
        warn(
          `[fyrqo] ${route.pattern}: \`revalidate.every\` needs a server that keeps time, and ${host.serverless} has none. A copy is refreshed by the first request after ${every} s, and by revalidatePath() / revalidateTag().`,
        )
      if (host.static)
        warn(
          `[fyrqo] ${route.pattern}: \`revalidate\` needs a server; a static host serves the file this build writes until the next build.`,
        )
    }
  }
}

/** The `guard` and the `before` hooks of a module: the values it exports, or whether its source exports any. */
export interface Gate {
  guard?: unknown
  before?: unknown
}

/** What of the app comes before every route's answer. */
export interface AppGates extends Gate {
  plugins?: readonly { name: string; before?: unknown }[]
  /** `api.defaultSecurity`. */
  security?: readonly string[] | undefined
  /** `app.revalidate.stale`. */
  stale?: number | false | undefined
}

/** What the config puts there; the hooks are in the hooks file. */
export const configGates = (config: ResolvedConfig): AppGates => ({
  plugins: config.plugins,
  security: config.app.api?.defaultSecurity,
  stale: config.app.revalidate?.stale,
})

/** A route as its gates see it: its layouts, its page and its endpoint, whose GET may name its own `security`. */
export interface GatedRoute {
  layouts: readonly Gate[]
  layoutIds?: readonly string[]
  page?: Gate | undefined
  endpoint?: Gate | undefined
  security?: readonly string[] | undefined
}

/** A page or a GET with `revalidate` that only the server caches. */
export interface ServerCached {
  /** What may refuse a request before the answer: `guard in admin/+layout`, `its own guard`. */
  by: string
  /** The `cache` to export when the answer is for everybody: what the route would say without that. */
  cache: string
}

/**
 * Why a page or GET with `revalidate` says `private, no-cache` to the caches in front of the app, and what to write
 * when its answer is for everybody. Nothing when it says its own `cache`, when nothing comes before the answer, or
 * when the copy has no end: other caches ask the server for such a page each time anyway.
 */
export function serverCached(
  route: GatedRoute,
  target: string,
  rules: ResolvedRules,
  app: AppGates,
): ServerCached | undefined {
  const rule = revalidateRule(rules.revalidate, app.stale ?? REVALIDATE_STALE)
  if (!rule || rules.cache !== undefined || rule.fresh === Number.POSITIVE_INFINITY)
    return undefined
  const hooks = (gate: Gate | undefined): boolean =>
    Array.isArray(gate?.before) ? gate.before.length > 0 : Boolean(gate?.before)
  // Its layouts, then its own.
  const levels = [...route.layouts, target === 'page' ? route.page : route.endpoint]
  const where = (what: string, at: number): string | undefined => {
    if (at === -1) return undefined
    return at < route.layouts.length
      ? `${what} in ${route.layoutIds?.[at] ?? 'a layout'}`
      : `its own ${what}`
  }
  // In the order they run.
  const secured = target !== 'page' && (route.security ?? app.security ?? []).length > 0
  const plugin = app.plugins?.find((p) => p.before && rules.plugins?.[p.name] !== null)
  const by =
    (secured && 'security') ||
    (plugin && `plugin ${plugin.name}`) ||
    where(
      'guard',
      levels.findIndex((l) => l?.guard),
    ) ||
    (hooks(app) && "the app's before hooks") ||
    where('before', levels.findIndex(hooks))
  return by ? { by, cache: derivedCacheControl(rule) } : undefined
}

/** The `security` of a GET's `route({ security })`, read from its handler as the OpenAPI document reads it. */
function securityOf(endpoint: RouteDef['endpoint']): string[] | undefined {
  const spec: unknown = endpoint?.GET && Reflect.get(endpoint.GET, 'openapi')
  return isRecord(spec) && Array.isArray(spec.security) ? spec.security.map(String) : undefined
}

/** What a route answers a visitor who only looks: its page and its GET, by the name a note gives them. */
function* readable(routes: readonly RouteDef[]) {
  for (const route of routes) {
    if (route.page) yield { route, target: 'page', name: route.pattern }
    if (route.endpoint?.GET) yield { route, target: 'GET', name: `GET ${route.pattern}` }
  }
}

/** The build's lines about such routes, one for each `cache` they would say. */
export function serverCachedNotes(
  routes: readonly RouteDef[],
  app: AppGates,
  paths?: readonly RulesByPath[],
): string[] {
  const byCache = new Map<string, string[]>()
  for (const { route, target, name } of readable(routes)) {
    const gated: GatedRoute = {
      ...route,
      layouts: route.ruleLayouts ?? route.layouts,
      security: securityOf(route.endpoint),
    }
    const found = serverCached(gated, target, buildRules(route, target, paths), app)
    if (found) byCache.set(found.cache, [...(byCache.get(found.cache) ?? []), name])
  }
  return [...byCache].map(
    ([cache, names]) =>
      `[fyrqo] ${names.join(', ')}: a guard, a hook or a credential comes before the answer and may refuse a request (\`fyrqo routes\` shows which), so only this server caches it: \`Cache-Control: ${CACHE_GUARDED}\`. If the answer is for everybody, let other caches keep it too: \`export const cache = '${cache}'\`.`,
  )
}

/** Whether a cache in front of the app sends its copy for a while without asking the server. */
const keptElsewhere = (cache: string | undefined): cache is string =>
  cache !== undefined &&
  !/\b(?:private|no-store|no-cache|s-maxage=0)\b/i.test(cache) &&
  // `public` alone: for as long as that cache keeps what has no age.
  (/\b(?:max-age|s-maxage|stale-while-revalidate)=[1-9]/i.test(cache) ||
    (/\bpublic\b/i.test(cache) && !/\bmax-?age=/i.test(cache)))

/**
 * The `Cache-Control` that the config's `headers` give a route with others: `/*`, say. One for its own address, or for
 * the folder it is in, is meant for it.
 */
function headerForAll(rules: readonly HeaderRule[], pattern: string) {
  const named = rules.filter((rule) => resolveHeaders([rule], pattern).has('cache-control')).at(-1)
  if (!named) return undefined
  const { path } = named
  const own = !/^\/\*{0,2}$/.test(path) && pathMatches(path, pattern, true)
  return { path, value: own ? undefined : resolveHeaders([named], pattern).get('cache-control') }
}

/**
 * The build's lines about pages and GETs behind a guard that other caches give to everybody, because a level the guard
 * does not stand in says so: a path rule or `headers` of the config, or a layout further out. A `cache` that is written
 * beside the guard or below it is meant for those routes.
 */
export function outerCacheNotes(
  routes: readonly RouteDef[],
  paths?: readonly RulesByPath[],
  headers: readonly HeaderRule[] = [],
): string[] {
  const found = new Map<string, string[]>()
  const beside = `Write \`export const cache = '${CACHE_GUARDED}'\` beside the guard. If the answer is for everybody, write the \`cache\` you want there.`
  const after = `Write \`'Cache-Control': '${CACHE_GUARDED}'\` for their own paths after it. If the answer is for everybody, write the value you want there.`
  for (const { route, target, name } of readable(routes)) {
    const { cache, from, headers: ownHeaders } = buildRules(route, target, paths)
    const own = target === 'page' ? route.page : route.endpoint
    const levels = [...(route.ruleLayouts ?? route.layouts), own]
    const guard = levels.map((level) => Boolean(level?.guard)).lastIndexOf(true)
    const at = routeLevels(route, target).findIndex((level) => level.from === from.cache)
    // They replace the `cache` of a page, and stand in for that of an endpoint. The route's own win over them.
    const named = [...Object.keys(ownHeaders?.set ?? {}), ...(ownHeaders?.remove ?? [])]
    const byHeaders =
      (target === 'page' || cache === undefined) && !named.some((n) => /^cache-control$/i.test(n))
        ? headerForAll(headers, route.pattern)
        : undefined
    const value = byHeaders ? (byHeaders.value ?? undefined) : cache
    if (!keptElsewhere(value) || (byHeaders ? guard === -1 : at >= guard)) continue
    const rule = at === -1 ? `\`rules['${from.cache}']\` in the config` : `\`${from.cache}\``
    const where = byHeaders ? `the \`headers\` for \`${byHeaders.path}\` in the config` : rule
    const said = `\`Cache-Control: ${value}\` from ${where} a cache in front of the app gives its copy to everybody. ${byHeaders ? after : beside}`
    found.set(said, [...(found.get(said) ?? []), name])
  }
  return [...found].map(
    ([said, names]) =>
      `[fyrqo] warning: ${firstOf(names)}: a guard decides who may read the answer, but with ${said}`,
  )
}

/** The same for the app a build wrote: `serverEntry` is its server, beside the bundle with the app's hooks. */
export async function buildNotes(
  config: ResolvedConfig,
  routes: readonly RouteDef[],
  serverEntry: string,
): Promise<string[]> {
  const app: { serverHooks?: Gate } = await import(join(dirname(serverEntry), 'app.js'))
  const { options }: { options: { headers?: HeaderRule[] } } = await import(serverEntry)
  const gates = { ...configGates(config), before: app.serverHooks?.before }
  const { rules } = config.app
  return [
    ...serverCachedNotes(routes, gates, rules),
    ...outerCacheNotes(routes, rules, options.headers),
  ]
}

/** Whether `app.cache.store` in the config is a store object: it can't reach a built server (`options.json`). */
export function storeObjectNote(cache: unknown): string | undefined {
  const store: unknown =
    typeof cache === 'object' && cache !== null && 'store' in cache ? cache.store : undefined
  return hasMethods(store, 'get', 'set', 'delete')
    ? '[fyrqo] app.cache.store: a CacheStore object in fyrqo.config.ts is not part of the built server (its options are JSON). Pass it where the handler is made: createApp(manifest, { ...options, cache: { store } }).'
    : undefined
}
