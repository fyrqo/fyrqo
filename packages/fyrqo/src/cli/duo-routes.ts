/**
 * Which routes of an app a server in Duoryn answers itself (RFC 0046). The app's JavaScript beside it answers the others,
 * so a route goes to Duoryn only when nothing around it would be lost: each reason not to is told by the build.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { PageFile } from '#compiler/duoryn'
import { isRecord } from '#config/guards'
import { type HeaderRule, resolveHeaders, wantsNonce } from '#config/headers'
import type { RouteDef } from '#router'
import type { App, AppOptions } from '#server'
import type { ResolvedConfig } from './config.ts'
import type { AppHooks } from './duo-hooks.ts'
import { type Frame, frameOf, islandScripts } from './duo-pages.ts'

/** The app as its build made it: the server entry. */
export interface BuiltRoutes {
  routes: RouteDef[]
  manifest?: App['manifest']
  /** What `src/hooks.ts` exports, when the app has one. */
  serverHooks?: App['hooks']
  options?: AppOptions
  serveOptions?: object
}

/** An endpoint or a page of the app: its file and the pattern of its route. */
export interface ServedRoute {
  readonly pattern: string
  readonly file: string
  readonly page?: ServedPage
}

/** What a page has around it. */
export interface ServedPage {
  /** Its layouts, the outermost first, and then the page itself. */
  readonly parts: readonly (PageFile & { readonly file: string })[]
  readonly frame: Frame
}

/** The islands of an app. */
export interface ServedIslands {
  /** Where the browser finds their code, by the path of their file from the root of the app. */
  readonly urls: Readonly<Record<string, string>>
  /** What the program knows of their scripts (`islandScripts`). */
  readonly scripts: string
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
  'securityReport',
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
  'method',
  'operationId',
  'params',
  'path',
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

/** The headers that a rule sets or removes, in small letters. */
const namedBy = ({ set, remove = [] }: HeaderRule): string[] =>
  [...Object.keys(set ?? {}), ...remove].map((name) => name.toLowerCase())

/**
 * What `src/hooks.ts` may export that has a part in every answer and no form in the program. It has `before` and `after`; the others run
 * in the JavaScript beside it, when it starts, for its own work or when it is told of something.
 */
const AROUND = ['codecs', 'handle', 'init'] as const

const HOOKS = 'hooks.ts'

/** What of the app runs around every request that is no file's, or changes every answer to one. */
function aroundApp(config: ResolvedConfig, app: BuiltRoutes): string[] {
  const { serverHooks: hooks } = app
  const files = ['plugins.ts', ...(hooks ? [] : [HOOKS])]
    .filter((name) => existsSync(join(config.srcDir, name)))
    .map(code)
  const own = AROUND.filter((name) => hooks?.[name]).map(
    (name) => `${code(name)} in ${code(HOOKS)}`,
  )
  const { api, ...rest } = app.options ?? {}
  const options = others(rest, new Set([...QUIET, 'headers']))
  if (api?.version) options.push('api.version')
  if (api?.defaultSecurity) options.push('api.defaultSecurity')
  if (config.api.validateResponses) options.push('api.validateResponses')
  if (!sameHeaders(rest)) options.push('headers')
  return [...files, ...own, ...options.map(code)]
}

/** What of the server does something with every request or answer, files included. */
const aroundServer = (app: BuiltRoutes): string[] =>
  others(app.serveOptions, OF_PROCESS).map((name) => code(`server.${name}`))

/** What of a page's file changes nothing about the answer to a visitor who only looks at it. */
const OF_PAGE = new Set(['action', 'default', 'head', 'loader'])

/** What of a layout only wraps pages. */
const OF_LAYOUT = new Set(['default', 'docs', 'head', 'loader'])

/** Why the page of `route` needs more than its own code and that of its layouts. */
function pageNeeds({ page, endpoint, layouts, loading }: RouteDef): string | undefined {
  if (page?.ssr === false) return 'the browser renders it (`ssr = false`)'
  const exported = others(page, OF_PAGE)
  if (exported.length) return `it exports ${exported.map(code).join(', ')}`
  if (endpoint) return 'a page and an endpoint at one address'
  if (loading) return 'a page with a `+loading` page'
  for (const layout of layouts)
    if (others(layout, OF_LAYOUT).length) return 'a layout above it does more than wrap pages'
  return undefined
}

/** What of the app's options the program can't do for a page. */
function aroundPages({ preferences, trailingSlash }: AppOptions): string | undefined {
  if (preferences?.declared?.length) return 'the app has preferences of the reader'
  return trailingSlash === 'ignore' ? "`trailingSlash: 'ignore'`" : undefined
}

/** The files of a page, or why it can't be compiled. */
function servedPage(
  config: ResolvedConfig,
  app: BuiltRoutes,
  route: RouteDef,
): ServedRoute | string {
  const { manifest, options = {} } = app
  const why = aroundPages(options)
  if (why) return why
  if (!manifest || manifest.islands?.[`:elements:${route.id}`]) return 'it has custom elements'
  const { page, layouts, layoutIds = [] } = route
  const frame = frameOf({ manifest, options, routes: [] }, route)
  if (!page || !frame) return 'a page'
  const parts = [...layouts, page].map((of, i) => ({
    kind: of === page ? ('page' as const) : ('layout' as const),
    file: join(config.routesDir, `${layoutIds[i] ?? join(route.id, '+page')}.tsx`),
    loader: of.loader !== undefined,
    head: typeof of.head === 'function',
  }))
  const file = parts.at(-1)?.file ?? ''
  if (parts.some((part) => !existsSync(part.file))) return 'it is no `.tsx` file'
  return { pattern: route.pattern, file, page: { parts, frame } }
}

/** Why the endpoint of `route` needs more than its own code. */
function needs(route: RouteDef): string | undefined {
  if (route.page) return pageNeeds(route)
  const endpoint: unknown = route.endpoint
  if (!isRecord(endpoint)) return 'no endpoint'
  const exported = others(endpoint, new Set([...METHODS, 'docs']))
  if (exported.length) return `it exports ${exported.map(code).join(', ')}`
  for (const layout of route.ruleLayouts ?? route.layouts)
    if (others(layout, OF_LAYOUT).length) return 'a layout above it does more than wrap pages'
  for (const method of METHODS) {
    const spec: unknown = typeof endpoint[method] === 'function' ? endpoint[method] : undefined
    const more = others(spec && Reflect.get(Object(spec), 'openapi'), DESCRIBES)
    if (more.length) return `${code('route()')} has ${more.map(code).join(', ')}`
  }
  return undefined
}

/** The endpoints and pages that Duoryn may answer when their code compiles, and the routes that stay JavaScript already now. */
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
  islands: ServedIslands | undefined
  /** The headers that `security.report` compares on pages, in an app with it. */
  compared: string[] | undefined
  /** The file with the app's hooks, when some run around its routes. */
  hooks: AppHooks | undefined
  /** The app has `handleError`. */
  told: boolean
} {
  const server = aroundServer(app)
  const around = [...aroundApp(config, app), ...server]
  const may: ServedRoute[] = []
  const stays: Stay[] = []
  for (const route of app.routes) {
    const why = needs(route)
    const file = join(config.routesDir, route.id, '+server.ts')
    const page = why || !route.page ? undefined : servedPage(config, app, route)
    if (why) stays.push({ pattern: route.pattern, why })
    else if (typeof page === 'string') stays.push({ pattern: route.pattern, why: page })
    else if (page) may.push(page)
    else if (!existsSync(file))
      stays.push({ pattern: route.pattern, why: 'it has no `+server.ts`' })
    else may.push({ pattern: route.pattern, file })
  }
  const report = app.options?.securityReport
  const lists = (['before', 'after'] as const).filter((list) => app.serverHooks?.[list]?.length)
  return {
    around,
    hooks: lists.length ? { file: join(config.srcDir, HOOKS), lists } : undefined,
    told: app.serverHooks?.handleError !== undefined,
    compared: report && [...new Set((report.inventory.headers ?? []).flatMap(namedBy))],
    may: around.length ? [] : may,
    stays,
    headers: sameHeaders(app.options ?? {}) ?? [],
    files: server.length === 0,
    islands: app.manifest && {
      urls: app.manifest.islands,
      scripts: islandScripts({ manifest: app.manifest, options: app.options ?? {} }),
    },
  }
}
