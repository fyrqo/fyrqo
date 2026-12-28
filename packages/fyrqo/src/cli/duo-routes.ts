/**
 * Which routes of an app a server in Duoryn answers itself (RFC 0046). The app's JavaScript beside it answers the others,
 * so a route goes to Duoryn only when nothing around it would be lost: each reason not to is told by the build.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '#config/guards'
import { resolveHeaders, wantsNonce } from '#config/headers'
import type { RouteDef } from '#router'
import type { AppOptions } from '#server'
import type { ResolvedConfig } from './config.ts'

/** The app as its build made it: the server entry. */
export interface BuiltRoutes {
  routes: RouteDef[]
  options?: AppOptions
  serveOptions?: object
}

/** An endpoint file of the app and the pattern of its route. */
export interface ServedRoute {
  readonly pattern: string
  readonly file: string
}

/** A route that the JavaScript answers, and why. */
export interface Stay {
  readonly pattern: string
  readonly why: string
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Options of an app that change nothing about the answer of a compiled endpoint: they are about pages, about what such an
 * endpoint can't use, or about form posts, which the JavaScript has.
 */
const QUIET = new Set([
  'builtins',
  'cache',
  'csrf',
  'data',
  'deferMaxTasks',
  'dev',
  'fetch',
  'head',
  'images',
  'invalidSearch',
  'islands',
  'jobs',
  'lang',
  'navigation',
  'preferences',
  'prerender',
  'realtime',
  'renderTimeout',
  'revalidate',
  'routes',
  'trustedOrigins',
  'viewTransitions',
  'viewport',
])

/** Headers that an endpoint's answer has of its own, so a rule for them depends on the answer. */
const OWN_HEADERS = [
  'cache-control',
  'clear-site-data',
  'content-length',
  'content-type',
  'set-cookie',
]

/** Options of the server that hold for its process, or that the JavaScript beside it follows by itself. */
const OF_PROCESS = new Set([
  'admin',
  'compress',
  'forwardedHeaders',
  'forwardedHost',
  'health',
  'host',
  'limits',
  'listen',
  'perProcess',
  'port',
  'queue',
  'queueTime',
  'requiredEnv',
  'reserve',
  'reserveInterval',
  'restartDelay',
  'retryAfter',
  'shutdown',
  'static',
  'trustProxy',
  'workers',
])

/** What of `route({ … })` only describes the operation, or is checked by the compiled server too. */
const DESCRIBES = new Set([
  'body',
  'description',
  'group',
  'operationId',
  'params',
  'query',
  'responses',
  'status',
  'successor',
  'summary',
  'tags',
])

/** The names of what is set in `of` and not in `known`. */
const others = (of: unknown, known: ReadonlySet<string>): string[] =>
  isRecord(of)
    ? Object.entries(of).flatMap(([name, value]) =>
        known.has(name) || value === undefined || value === false ? [] : [name],
      )
    : []

const code = (name: string): string => `\`${name}\``

/** The headers that all answers get from the config, or may not have (`null`), or `undefined` where they differ from one to another. */
function sameHeaders({ headers: rules = [] }: AppOptions): [string, string | null][] | undefined {
  const some = rules.filter(({ set, remove }) => Object.keys(set ?? {}).length || remove?.length)
  if (some.some(({ path }) => path !== '/*' && path !== '/') || wantsNonce(some)) return undefined
  const all = resolveHeaders(some, '/')
  if (OWN_HEADERS.some((name) => all.has(name))) return undefined
  return [...all]
}

/** What of the app runs around every request that is no file's, or changes every answer to one. */
function aroundApp(config: ResolvedConfig, app: BuiltRoutes): string[] {
  const files = ['hooks', 'plugins']
    .map((name) => join(config.srcDir, `${name}.ts`))
    .filter((file) => existsSync(file))
    .map((file) => code(file.slice(config.srcDir.length + 1)))
  const { api, ...rest } = app.options ?? {}
  const options = others(rest, new Set([...QUIET, 'headers']))
  if (api?.version) options.push('api.version')
  if (api?.defaultSecurity) options.push('api.defaultSecurity')
  if (config.api.validateResponses) options.push('api.validateResponses')
  if (!sameHeaders(rest)) options.push('headers')
  return [...files, ...options.map(code)]
}

/** What of the server does something with every request or answer, files included. */
const aroundServer = (app: BuiltRoutes): string[] =>
  others(app.serveOptions, OF_PROCESS).map((name) => code(`server.${name}`))

/** Why the endpoint of `route` needs more than its own code. */
function needs(route: RouteDef): string | undefined {
  if (route.page) return 'a page'
  const endpoint: unknown = route.endpoint
  if (!isRecord(endpoint)) return 'no endpoint'
  const exported = others(endpoint, new Set([...METHODS, 'docs']))
  if (exported.length) return `it exports ${exported.map(code).join(', ')}`
  for (const layout of route.ruleLayouts ?? route.layouts)
    if (others(layout, new Set(['default', 'docs', 'head', 'loader'])).length)
      return 'a layout above it does more than wrap pages'
  for (const method of METHODS) {
    const spec: unknown = typeof endpoint[method] === 'function' ? endpoint[method] : undefined
    const more = others(spec && Reflect.get(Object(spec), 'openapi'), DESCRIBES)
    if (more.length) return `${code('route()')} has ${more.map(code).join(', ')}`
  }
  return undefined
}

/** The endpoints that Duoryn may answer when their code compiles, and the routes that stay JavaScript already now. */
export function duoRoutes(
  config: ResolvedConfig,
  app: BuiltRoutes,
): {
  around: string[]
  may: ServedRoute[]
  stays: Stay[]
  headers: [string, string | null][]
  /** The program can send the app's files itself. */
  files: boolean
} {
  const server = aroundServer(app)
  const around = [...aroundApp(config, app), ...server]
  const may: ServedRoute[] = []
  const stays: Stay[] = []
  for (const route of app.routes) {
    const why = needs(route)
    const file = join(config.routesDir, route.id, '+server.ts')
    if (why) stays.push({ pattern: route.pattern, why })
    else if (!existsSync(file))
      stays.push({ pattern: route.pattern, why: 'it has no `+server.ts`' })
    else may.push({ pattern: route.pattern, file })
  }
  return {
    around,
    may: around.length ? [] : may,
    stays,
    headers: sameHeaders(app.options ?? {}) ?? [],
    files: server.length === 0,
  }
}
