import { readFileSync } from 'node:fs'
import { readRuleExports } from '#compiler/rust'
import { readEnv } from '#config'
import {
  CACHE_GUARDED,
  CHANNEL_PREFIX,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  RATE_LIMIT_KEY,
} from '#config/defaults'
import {
  deployLists,
  describeLists,
  type RouteLists,
  routeKept,
  servedByAll,
  unmatched,
} from '#config/paths'
import { buildRules, fileRoute, type ResolvedRules, RULE_KEYS, routeTargets } from '#router/rules'
import { scanRoutes } from '#router/scan'
import type { RulesByPath } from '#spec'
import { type AppGates, type ServerCached, serverCached } from './render-options.ts'
import { endpointSummaries } from './route-summaries.ts'

/** One route as `fyrqo routes` shows it. */
export interface RouteLine {
  pattern: string
  kind: 'page' | 'endpoint' | 'page + endpoint' | 'channel'
  served: boolean
  /** An endpoint's layouts, outermost first (`admin/+layout`): their guards, rules, hooks and `docs` cover it. */
  layouts?: readonly string[]
  /**
   * Its effective rules, for its page (`page`) and each method, each value with where it came from; `cached` when it
   * has `revalidate` and only the server caches it.
   */
  rules: { target: string; rules: ResolvedRules; cached?: ServerCached | undefined }[]
  /** What the endpoint says each method is for (`route({ summary })`, or its contract's), by method. */
  summaries?: Readonly<Record<string, string>>
  /** Rule exports that are not literals: their values are known only once the route runs. */
  computed: string[]
}

/**
 * Every route the app has, whether `backend.routes`, narrowed by the deploy-time lists, serves it, and its rules:
 * the config's path rules that match its pattern, its layouts', its own, its methods' (RFC 0019 §7). Then its realtime
 * channels (`channels`, by name). `app`: what of the app comes before every answer, with the file of its hooks.
 */
export async function routeReport(
  routesDir: string,
  lists: RouteLists | undefined,
  apiBase?: string,
  paths?: readonly RulesByPath[],
  endpoints?: ReadonlyMap<string, string>,
  {
    hooks,
    channels = [],
    ...app
  }: AppGates & { hooks?: string | undefined; channels?: readonly string[] } = {},
): Promise<{ routes: RouteLine[]; unmatched: string[] }> {
  const { routes } = await scanRoutes(routesDir, { apiBase, endpoints })
  const deployed = deployLists(readEnv(ENV_ROUTES_INCLUDE), readEnv(ENV_ROUTES_EXCLUDE))
  const files = new Map<string, ReturnType<typeof readRuleExports>>()
  const read = (file: string) => {
    let found = files.get(file)
    if (!found) {
      found = readRuleExports(file, readFileSync(file, 'utf8'))
      files.set(file, found)
    }
    return found
  }
  const summaries = endpointSummaries()
  const gates: AppGates = { ...app, ...(hooks ? { before: read(hooks).before } : {}) }
  const lines = routes
    .map((r): RouteLine => {
      const { route, method } = fileRoute(r, routesDir, read)
      const own = [r.page, r.endpoint, ...(r.ruleLayouts ?? r.layouts)].filter(
        (f) => f !== undefined,
      )
      const endpoint = r.endpoint ? read(r.endpoint) : undefined
      const gated = {
        layouts: (r.ruleLayouts ?? r.layouts).map(read),
        layoutIds: route.layoutIds ?? [],
        page: r.page ? read(r.page) : undefined,
        endpoint,
        security: endpoint?.security,
      }
      return {
        pattern: r.pattern,
        kind: r.page && r.endpoint ? 'page + endpoint' : r.page ? 'page' : 'endpoint',
        served: routeKept(lists, r.pattern) && routeKept(deployed, r.pattern),
        ...(r.endpoint ? { layouts: route.layoutIds ?? [], summaries: summaries(r.endpoint) } : {}),
        rules: routeTargets(route).map((target) => {
          const rules = buildRules(route, target, paths, method)
          const kept = target === 'page' || target === 'GET'
          return {
            target,
            rules,
            cached: kept ? serverCached(gated, target, rules, gates) : undefined,
          }
        }),
        computed: own.flatMap((f) => read(f).computed.map((name) => `${name} (${f})`)),
      }
    })
    .sort((a, b) => a.pattern.localeCompare(b.pattern))
  const live = channels.map((name): RouteLine => {
    const pattern = CHANNEL_PREFIX + name
    const served = servedByAll([lists, deployed], pattern)
    return { pattern, kind: 'channel', served, rules: [], computed: [] }
  })
  const all = [...lines, ...live]
  return {
    routes: all,
    unmatched: unmatched(
      lists,
      all.map((r) => r.pattern),
    ),
  }
}

/** `fyrqo routes`: the table, then what the lists are and what they match nothing of. */
export function formatRouteReport(
  report: { routes: RouteLine[]; unmatched: string[] },
  lists: RouteLists | undefined,
  bodyBytes?: number,
): string {
  const width = Math.max(5, ...report.routes.map((r) => r.pattern.length))
  const rows = report.routes.flatMap((r) => [
    `${r.served ? '✓' : '·'} ${r.pattern.padEnd(width)}  ${r.kind}${r.served ? '' : '  (left out)'}`,
    ...(r.layouts ? [`    layouts ${r.layouts.join(', ') || 'none'}`] : []),
    ...Object.entries(r.summaries ?? {}).map(([method, text]) => `    ${method.padEnd(7)} ${text}`),
    ...r.rules.flatMap((rule) => ruleLines(rule, bodyBytes)),
    ...r.computed.map((c) => `    ? ${c}: not a literal, known when the route runs`),
  ])
  const served = report.routes.filter((r) => r.served).length
  return [
    ...rows,
    '',
    `${served} of ${report.routes.length} routes served${lists ? ` (backend.routes: ${describeLists(lists)})` : ''}`,
    ...report.unmatched.map((p) => `! "${p}" matches no route`),
  ].join('\n')
}

/**
 * One line per rule of a page or method: its value, and where it came from. A plugin's key (RFC 0031) as JSON. A route
 * only the server caches says so, with the `cache` to export when its answer is for everybody.
 */
function ruleLines(
  { target, rules, cached }: RouteLine['rules'][number],
  bodyBytes: number | undefined,
): string[] {
  const line = (key: string, value: string, from = rules.from[key]) =>
    `    ${target.padEnd(7)} ${key}: ${value}  ← ${from}`
  return [
    ...RULE_KEYS.filter((key) => rules.from[key] !== undefined).map((key) =>
      line(key, rules.off.includes(key) ? 'off' : describeRule(rules, key, bodyBytes)),
    ),
    ...(cached
      ? [
          line(
            'cache',
            CACHE_GUARDED,
            `${cached.by} (for everybody: export const cache = '${cached.cache}')`,
          ),
        ]
      : []),
    ...Object.entries(rules.plugins ?? {}).map(([key, value]) =>
      line(key, value === null ? 'off' : JSON.stringify(value)),
    ),
  ]
}

/** A rule's value in words. */
function describeRule(
  rules: ResolvedRules,
  key: (typeof RULE_KEYS)[number],
  bodyBytes = Number.POSITIVE_INFINITY,
): string {
  switch (key) {
    case 'rateLimit': {
      const r = rules.rateLimit?.rule
      return r ? `${r.limit} per ${r.window}s by ${r.key ?? RATE_LIMIT_KEY}` : ''
    }
    case 'headers': {
      const h = rules.headers
      const set = Object.entries(h?.set ?? {}).map(([k, v]) => `${k}: ${v}`)
      return [...set, ...(h?.remove ?? []).map((k) => `${k}: removed`)].join('; ')
    }
    case 'cors': {
      const c = rules.cors
      return c ? `origins ${c.origins.join(', ')}` : 'off'
    }
    case 'bodyLimit':
      return `${rules.bodyLimit} bytes${(rules.bodyLimit ?? 0) > bodyBytes ? ` (server.limits.bodyBytes stops at ${bodyBytes})` : ''}`
    case 'timeout':
      return `${rules.timeout} ms`
    case 'revalidate': {
      const r = rules.revalidate
      const parts = [
        r?.after !== undefined ? `after ${r.after}s` : '',
        r?.every !== undefined ? `every ${r.every}s` : '',
        r?.stale !== undefined ? `stale ${r.stale === false ? 'never' : `${r.stale}s`}` : '',
        r?.tags?.length ? `tags ${r.tags.join(', ')}` : '',
        r?.query ? `query ${r.query.join(', ') || 'none'}` : '',
      ]
      return parts.filter(Boolean).join(', ') || 'until invalidated'
    }
    default:
      return String(rules[key])
  }
}
