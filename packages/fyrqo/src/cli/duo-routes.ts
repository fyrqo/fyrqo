/**
 * Which routes of an app a server in Duoryn answers itself (RFC 0046). The app's JavaScript beside it answers the others,
 * so a route goes to Duoryn only when nothing around it would be lost: each reason not to is told by the build.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { HookList, PageFile } from '#compiler/duoryn'
import { ETAG, INVALID_SEARCH, SESSION_STORE } from '#config/defaults'
import { isRecord } from '#config/guards'
import { answersByLibrary } from '#openapi/portable'
import type { RouteDef } from '#router'
import { ACTION, ENDPOINT_METHODS } from '#router/rules'
import { type App, type AppOptions, type SessionSettings, sessionsCode } from '#server'
import type { ResolvedConfig } from './config.ts'
import { type Half, halvesOf, nameOf, type Shared, sharedBy } from './duo-halves.ts'
import type { AppHooks } from './duo-hooks.ts'
import { besideKept, KEPT_FILE, type Kept, keptBy } from './duo-kept.ts'
import { limitsOf, type ServedLimits, type Trusted } from './duo-limits.ts'
import type { Notes } from './duo-notes.ts'
import { type Frame, frameOf, islandScripts } from './duo-pages.ts'
import { type AnswerRules, namedBy, rulesOfRoute } from './duo-rules.ts'
import { type Packs, servingOf } from './duo-serving.ts'
import { type Versions, versionsOf } from './duo-versions.ts'

/** The app as its build made it: the server entry. */
export interface BuiltRoutes {
  routes: RouteDef[]
  manifest?: App['manifest']
  /** What `src/hooks.ts` exports, when the app has one. */
  serverHooks?: App['hooks']
  options?: AppOptions
  /** Its folders with error pages. */
  fallbacks?: App['fallbacks'] | undefined
  serveOptions?: object
}

/** An endpoint or a page of the app: its file and the pattern of its route. */
export interface ServedRoute {
  /** Its folder in `src/routes`, by which the log names it. */
  readonly id?: string | undefined
  readonly pattern: string
  readonly file: string
  readonly page?: ServedPage
  /** The files on the way to it that have a guard or hooks: its layouts, the outermost first, and its own. */
  readonly asked?: readonly AppHooks[] | undefined
  /** What the rules say of its answers, by the method (`GET` for a page). */
  readonly rules?: ReadonlyMap<string, AnswerRules>
  /** The program gives out the copies of it, which the JavaScript makes (`revalidate`). */
  readonly kept?: Kept | undefined
  /** Which of a page and an endpoint at one address it is. */
  readonly half?: Half
  /** It has `idempotent`: the JavaScript keeps the answers to requests with an `Idempotency-Key`. */
  readonly keyed?: boolean
  /** Of a page: why the rules leave its forms to the JavaScript. */
  readonly action?: string | undefined
  /** It is the page of an error, or the place of all addresses without a route: none leads to it. */
  readonly failure?: boolean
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
  // It tags what `revalidate` keeps, which the JavaScript has.
  'cdn',
  'cors',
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
  'rules',
  'securityReport',
  'trustedOrigins',
  'viewTransitions',
  'viewport',
])

/** What of `route({ … })` only describes the operation, or is checked by the compiled server too. */
const DESCRIBES = new Set([
  'after',
  'before',
  'body',
  // `askedOf` in `duo-rules.ts`.
  'deprecated',
  'description',
  'group',
  'method',
  'operationId',
  'params',
  'path',
  'query',
  'responses',
  'rules',
  'security',
  'status',
  'successor',
  'summary',
  'sunset',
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

/**
 * What `src/hooks.ts` may export that has a part in every answer and no form in the program (`LISTS` have one). The others run
 * in the JavaScript beside it, when it starts, for its own work or when it is told of something.
 */
const AROUND = ['codecs'] as const

/** Those that are compiled. */
const LISTS = ['handle', 'before', 'after'] as const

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
  const options = others(
    rest,
    new Set([...QUIET, 'etag', 'headers', 'i18n', 'rateLimit', 'session', 'site', 'trailingSlash']),
  )
  if (rest.session && !readable(rest.session)) options.push('session.store')
  return [...files, ...own, ...options.map(code)]
}

/** The settings of sessions with the defaults. */
export type SessionConfig = ReturnType<typeof sessionsCode.config>

/** Whether the program can read these sessions: those of a store are elsewhere. */
const readable = ({ store = SESSION_STORE }: SessionSettings): boolean => store === 'cookie'

/** What a layout, a page or an endpoint may have around it, in the order in which it runs. */
const ASKS = ['guard', 'before', 'after'] as const

/** What `route({ … })` may have around its method. */
const INNER = ['before', 'after'] as const

/** What of a page's file changes nothing about the answer to a visitor who only looks at it. */
const OF_PAGE = new Set([
  ...ASKS,
  'action',
  'cache',
  'default',
  'head',
  'idempotent',
  'loader',
  'rateLimit',
  'rules',
  'search',
])

/** What of an endpoint's file the program has. */
const OF_ENDPOINT = new Set([
  ...ENDPOINT_METHODS,
  ...ASKS,
  'cache',
  'docs',
  'idempotent',
  'rateLimit',
  'rules',
  'search',
])

/** What of a layout only wraps pages. */
const OF_LAYOUT = new Set([...ASKS, 'default', 'docs', 'head', 'loader', 'rules'])

/** What `names` ask for that the program does not do. The program sends the files that a build made ahead of requests. */
const exports = (names: readonly string[]): string =>
  names.every((name) => name === 'prerender')
    ? 'only for addresses that `prerender` made no file for'
    : `it exports ${names.map(code).join(', ')}`

/** What else may stand in the file of a route whose answers the JavaScript makes. */
const OF_KEPT = ['prerender', 'revalidate']

/** The file of `route`, when the program can give out its copies. */
function keptFile(config: ResolvedConfig, route: RouteDef): string | undefined {
  const known = route.page ? OF_PAGE : OF_ENDPOINT
  if (others(route.page ?? route.endpoint, new Set([...known, ...OF_KEPT])).length) return undefined
  if (wrapsMore(route)) return undefined
  const file = join(config.routesDir, route.id, route.page ? '+page.tsx' : '+server.ts')
  return existsSync(file) ? file : undefined
}

/** Whether a layout above `route` does more than the program knows of. */
const wrapsMore = (route: RouteDef): boolean =>
  (route.ruleLayouts ?? route.layouts).some((layout) => others(layout, OF_LAYOUT).length > 0)

/** Why the page of `route` needs more than its own code and that of its layouts. */
function pageNeeds({ page, endpoint, layouts }: RouteDef): string | undefined {
  const exported = others(page, OF_PAGE)
  if (exported.length) return exports(exported)
  if (endpoint) return 'a page and an endpoint at one address, with `api.version`'
  for (const layout of layouts)
    if (others(layout, OF_LAYOUT).length) return 'a layout above it does more than wrap pages'
  return undefined
}

/** Which of `lists` a file exports. */
const listsIn = <L extends HookList>(of: object | undefined, lists: readonly L[]): L[] =>
  lists.filter((list) => {
    const hook: unknown = of && Reflect.get(of, list)
    return typeof hook === 'function' || (Array.isArray(hook) && hook.length > 0)
  })

/** The files with a guard or hooks on the way to `route`, whose own file is `file`. */
function askedBy(config: ResolvedConfig, route: RouteDef, file: string): AppHooks[] | undefined {
  const files = (route.ruleLayouts ?? route.layouts).map((of, i) => {
    const path = join(config.routesDir, route.layoutIds?.[i] ?? '')
    return { file: existsSync(`${path}.tsx`) ? `${path}.tsx` : `${path}.ts`, of }
  })
  const all = [...files, { file, of: route.page ?? route.endpoint }].flatMap(
    ({ file: from, of }) => {
      const lists = listsIn(of, ASKS)
      return lists.length ? [{ file: from, lists }] : []
    },
  )
  // Those of a method stand in its `route()`.
  const own = ENDPOINT_METHODS.filter((method) => METHODS.has(method)).flatMap((method) => {
    const spec: unknown = Reflect.get(Object(route.endpoint?.[method]), 'openapi')
    const lists = listsIn(isRecord(spec) ? spec : undefined, INNER)
    return lists.length ? [{ file, lists, method }] : []
  })
  return all.length + own.length ? [...all, ...own] : undefined
}

/** The nearest `+loading` page at or above `folder`. */
function loadingFile(routes: string, folder: string): string | undefined {
  const file = join(folder, '+loading.tsx')
  if (existsSync(file)) return file
  const isOther = ['ts', 'jsx', 'js'].some((end) => existsSync(join(folder, `+loading.${end}`)))
  return isOther || folder === routes ? undefined : loadingFile(routes, dirname(folder))
}

/** The files of a page, or why it can't be compiled. */
function servedPage(
  config: ResolvedConfig,
  app: BuiltRoutes,
  route: RouteDef,
): ServedRoute | string {
  const { manifest, options = {} } = app
  if (!manifest) return 'a page'
  const { page, layouts, layoutIds = [] } = route
  const frame = frameOf({ manifest, options, routes: [] }, route)
  if (!page || !frame) return 'a page'
  const parts = [...layouts, page].map((of, i) => ({
    kind: of === page ? ('page' as const) : ('layout' as const),
    file: join(config.routesDir, `${layoutIds[i] ?? join(route.id, '+page')}.tsx`),
    loader: of.loader !== undefined,
    head: typeof of.head === 'function',
    ...(of === page && page.ssr === false
      ? { apart: { filled: route.loading !== undefined } }
      : {}),
    ...(of === page && page.ssr !== false && route.loading ? { loading: true } : {}),
  }))
  const file = parts.at(-1)?.file ?? ''
  if (parts.some((part) => !existsSync(part.file))) return 'it is no `.tsx` file'
  if (page.ssr !== false || !route.loading)
    return { pattern: route.pattern, file, page: { parts, frame } }
  const loading = loadingFile(config.routesDir, dirname(file))
  if (!loading) return 'its `+loading` page is no `.tsx` file'
  const inside = {
    kind: 'inside' as const,
    file: loading,
    loader: false,
    head: false,
    loading: true,
  }
  return { pattern: route.pattern, file, page: { parts: [...parts, inside], frame } }
}

/** Why the endpoint of `route` needs more than its own code. */
function needs(route: RouteDef, checked: boolean): string | undefined {
  if (route.page) return pageNeeds(route)
  const endpoint: unknown = route.endpoint
  if (!isRecord(endpoint)) return 'no endpoint'
  const exported = others(endpoint, OF_ENDPOINT)
  if (exported.length) return exports(exported)
  if (wrapsMore(route)) return 'a layout above it does more than wrap pages'
  for (const method of METHODS) {
    const spec: unknown = typeof endpoint[method] === 'function' ? endpoint[method] : undefined
    if (checked && answersByLibrary(spec)) return 'only its library can check an answer of it'
    const more = others(spec && Reflect.get(Object(spec), 'openapi'), DESCRIBES)
    if (more.length) return `${code('route()')} has ${more.map(code).join(', ')}`
  }
  return undefined
}

/** The endpoints and pages that Duoryn may answer when their code compiles, and what the app has around them. */
export interface DuoRoutes {
  around: string[]
  may: ServedRoute[]
  stays: Stay[]
  /** The addresses with a page and an endpoint. */
  shared: ReadonlyMap<string, Shared>
  /** The program can send the app's files itself. */
  files: boolean
  /** What the build has made of routes too: not where the host of a request chooses the language of a page. */
  made: boolean
  islands: ServedIslands | undefined
  /** The headers that `security.report` compares on pages, in an app with it. */
  compared: string[] | undefined
  /** The file with the app's hooks, when some run around its routes. */
  hooks: AppHooks | undefined
  /** The app has `handleError`. */
  told: boolean
  /** It has no `audit` of its own. */
  audits: boolean
  /** It has `init`, which runs before the first answer. */
  begins: boolean
  /** `compression()`: which answers are compressed. */
  packs: Packs | undefined
  /** `profile()`: who has its token is told the times of a request. */
  profiled: boolean
  /** What the program notes of its requests: `requestId()` and `logs()`. */
  notes: Notes | undefined
  /** What a proxy is believed. */
  trust: Trusted
  /** A query that does not fit the `search` of its route is refused. */
  refusesSearch: boolean
  /** `api.version`: the rule, and the endpoints that the program may answer by it. */
  versions: Versions | undefined
  /** `etag()`: its answers have a tag. */
  tags: boolean
  /** Its sessions, which are in their cookies. */
  session: SessionConfig | undefined
  /** The rate limits that the program counts. */
  limits: ServedLimits | undefined
}

/** `route` with the hooks in front of its copies, when the program gives those out. */
function servedCopies(
  config: ResolvedConfig,
  app: BuiltRoutes,
  route: RouteDef,
): ServedRoute | undefined {
  const kept = config.backend.runtime === 'rust' ? undefined : keptBy(app, route)
  const file = kept && keptFile(config, route)
  if (!file) return undefined
  const asked = askedBy(config, route, file)?.filter(({ method }) => method === undefined)
  return {
    pattern: route.pattern,
    file: join(config.routesDir, route.id, KEPT_FILE),
    kept,
    asked: asked?.length ? asked : undefined,
  }
}

/** Reads the app for a server in Duoryn: `may` compile, and `stays` are the routes that are JavaScript already now. */
export function duoRoutes(config: ResolvedConfig, app: BuiltRoutes): DuoRoutes {
  const { around: server, packs, profiled, notes, trust } = servingOf(app.serveOptions)
  const around = [...aroundApp(config, app), ...server]
  const limits = around.length ? undefined : limitsOf(config, app.routes, app.options ?? {})
  const may: ServedRoute[] = []
  const stays: Stay[] = []
  // What an endpoint and a page at one address have by path would be the JavaScript's to tell apart there.
  const apart = app.options?.api?.version === undefined
  const all = app.routes.flatMap((route) => halvesOf(route, apart))
  const shared = sharedBy(apart ? app.routes : [])
  for (const { route, half, why: clash } of all) {
    // The JavaScript has one shelf for an address, so no copy of one of two answers to GET is on it.
    const isAsked = shared.get(route.pattern)?.get || half?.of === 'endpoint'
    const copies = isAsked ? undefined : servedCopies(config, app, route)
    const why = copies ? undefined : (clash ?? needs(route, config.api.validateResponses))
    const file = join(config.routesDir, route.id, '+server.ts')
    const page = why || copies || !route.page ? undefined : servedPage(config, app, route)
    const { pattern } = route
    const named = nameOf({ pattern, ...(half && { half }) })
    const rulesFor = (targets?: readonly string[]) =>
      rulesOfRoute(
        route,
        app.options ?? {},
        packs !== undefined,
        limits?.routes.has(pattern),
        targets,
      )
    const rules = why ? '' : rulesFor(copies && [route.page ? 'page' : 'GET'])
    if (why) stays.push({ pattern: named, why })
    else if (typeof page === 'string') stays.push({ pattern, why: page })
    else if (!page && !copies && !existsSync(file))
      stays.push({ pattern: named, why: 'it has no `+server.ts`' })
    else if (typeof rules === 'string') stays.push({ pattern: named, why: rules })
    else if (copies) {
      may.push({ ...copies, id: route.id, rules })
      for (const method of besideKept(route))
        stays.push({ pattern: `${method} ${pattern}`, why: 'beside answers with `revalidate`' })
    } else if ([...rules.values()].some(({ revalidate }) => revalidate))
      stays.push({ pattern: named, why: 'a rule for `revalidate`' })
    else {
      const served = page ?? { pattern, file }
      if (!page && route.endpoint?.OPTIONS)
        stays.push({
          pattern: `OPTIONS ${pattern}`,
          why: 'browsers ask it once, and the JavaScript answers',
        })
      const posts = route.page?.action ? rulesFor([ACTION]) : undefined
      may.push({
        ...served,
        ...(half && { half }),
        ...((route.page ?? route.endpoint)?.idempotent && { keyed: true }),
        id: route.id,
        rules: typeof posts === 'object' ? new Map([...rules, ...posts]) : rules,
        action: typeof posts === 'string' ? posts : undefined,
        asked: askedBy(config, route, served.file),
      })
    }
  }
  const report = app.options?.securityReport
  const { headers = [], rules = [], rateLimit = {}, api } = app.options ?? {}
  const paths = [...[...headers, ...rules].map(({ path }) => path), ...Object.keys(rateLimit)]
  const rule = api?.version
  const own = may.filter(({ page }) => !page).map(({ pattern }) => pattern)
  const lists = listsIn(app.serverHooks, LISTS)
  return {
    around,
    hooks: lists.length ? { file: join(config.srcDir, HOOKS), lists } : undefined,
    told: app.serverHooks?.handleError !== undefined,
    audits: app.serverHooks?.audit === undefined,
    begins: app.serverHooks?.init !== undefined,
    compared: report && [...new Set((report.inventory.headers ?? []).flatMap(namedBy))],
    may: around.length ? [] : may,
    stays,
    shared,
    tags: app.options?.etag ?? ETAG,
    refusesSearch: (app.options?.invalidSearch ?? INVALID_SEARCH) === '400',
    session:
      app.options?.session && sessionsCode.config(app.options.session, app.options.dev === true),
    limits,
    packs,
    profiled,
    notes,
    trust,
    versions: rule && versionsOf(rule, own, paths),
    files: server.length === 0,
    made: app.options?.i18n?.routing !== 'domain',
    islands: app.manifest && {
      urls: app.manifest.islands,
      scripts: islandScripts({ manifest: app.manifest, options: app.options ?? {} }),
    },
  }
}
