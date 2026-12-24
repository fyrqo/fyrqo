// Type tests of `fyrqo/router`: matching, render options, hooks and the route module shapes (RFC 0020). Type-checked
// by `bun run typecheck`, never run. The types `fyrqo` re-exports are the same types here.
import { expectTypeOf } from 'bun:test'
import type * as main from 'fyrqo'
import {
  type ActionData,
  type After,
  type ApiStatus,
  type AuditEvent,
  type Before,
  type BeforeResult,
  type Boundary,
  background,
  buildPath,
  type CacheDirectives,
  type CacheHeader,
  type ConfigRules,
  type CookieOptions,
  type Cookies,
  cacheControlOf,
  cacheHeaderOf,
  compilePattern,
  createMatcher,
  createPrefixMatcher,
  type DataLayoutProps,
  type DataPageProps,
  derivedCacheControl,
  type EndpointHandler,
  type EndpointId,
  type EndpointModule,
  type ErrorModule,
  type ErrorProps,
  type Fallback,
  fileFor,
  type Guard,
  type HeadData,
  type HookLocals,
  type HookRequestContext,
  type HooksFile,
  type HrefArgs,
  type HrefOptions,
  hostPlatform,
  href,
  type LayoutId,
  type LayoutModule,
  type LayoutProps,
  type Layouts,
  type LoaderData,
  type LoadingModule,
  type Locale,
  type Locales,
  type Locals,
  type Match,
  type PageId,
  type PageModule,
  type PageProps,
  type Params,
  type Platform,
  type Prerender,
  prerenderEntries,
  type RequestContext,
  type Revalidate,
  type RevalidateOptions,
  type RevalidateRule,
  type RouteDef,
  type RouteDocs,
  type RouteId,
  type RouteInfo,
  type RouteLayoutProps,
  type RouteLocals,
  type RoutePageProps,
  type RouteParams,
  type Routes,
  type Rules,
  requestLocals,
  revalidateOf,
  revalidateRule,
  routed,
  runAfter,
  runBefore,
  type SearchInput,
  type SearchParams,
  type SearchValue,
  type Session,
  type SessionData,
  type SessionValues,
  searchString,
  sequence,
  type TlsInfo,
  type TlsPeer,
  type UnknownRoute,
} from 'fyrqo/router'
import { error, type HookContext, type HttpError, redirect } from 'fyrqo/server'
import type { ROUTE_EXPORTS } from '../../src/compiler/server-exports.ts'

// The types `fyrqo` re-exports are these.
expectTypeOf<ActionData<{ action: () => 1 }>>().toEqualTypeOf<
  main.ActionData<{ action: () => 1 }>
>()
expectTypeOf<AuditEvent>().toEqualTypeOf<main.AuditEvent>()
expectTypeOf<CookieOptions>().toEqualTypeOf<main.CookieOptions>()
expectTypeOf<Cookies>().toEqualTypeOf<main.Cookies>()
expectTypeOf<EndpointHandler>().toEqualTypeOf<main.EndpointHandler>()
expectTypeOf<EndpointId>().toEqualTypeOf<main.EndpointId>()
expectTypeOf<ErrorProps>().toEqualTypeOf<main.ErrorProps>()
expectTypeOf<Guard>().toEqualTypeOf<main.Guard>()
expectTypeOf<HeadData>().toEqualTypeOf<main.HeadData>()
expectTypeOf(href).toEqualTypeOf<typeof main.href>()
expectTypeOf<HrefArgs<'/x'>>().toEqualTypeOf<main.HrefArgs<'/x'>>()
expectTypeOf<HrefOptions>().toEqualTypeOf<main.HrefOptions>()
expectTypeOf<LayoutId>().toEqualTypeOf<main.LayoutId>()
expectTypeOf<LayoutProps<{ a: 1 }>>().toEqualTypeOf<main.LayoutProps<{ a: 1 }>>()
expectTypeOf<LoaderData<{ loader: () => 1 }>>().toEqualTypeOf<
  main.LoaderData<{ loader: () => 1 }>
>()
expectTypeOf<Locals>().toEqualTypeOf<main.Locals>()
expectTypeOf<PageId>().toEqualTypeOf<main.PageId>()
expectTypeOf<PageProps<{ a: 1 }>>().toEqualTypeOf<main.PageProps<{ a: 1 }>>()
expectTypeOf<Params>().toEqualTypeOf<main.Params>()
expectTypeOf<Platform>().toEqualTypeOf<main.Platform>()
expectTypeOf<RequestContext>().toEqualTypeOf<main.RequestContext>()
expectTypeOf<RouteId>().toEqualTypeOf<main.RouteId>()
expectTypeOf<RouteParams<'/x'>>().toEqualTypeOf<main.RouteParams<'/x'>>()
expectTypeOf<SearchInput<'/x'>>().toEqualTypeOf<main.SearchInput<'/x'>>()
expectTypeOf<SearchParams<'/x'>>().toEqualTypeOf<main.SearchParams<'/x'>>()
expectTypeOf<Session>().toEqualTypeOf<main.Session>()
expectTypeOf<SessionData>().toEqualTypeOf<main.SessionData>()

// Routes, Layouts and Locales: empty until `fyrqo sync` declares the app's.
expectTypeOf<keyof Routes>().toBeNever()
expectTypeOf<keyof Layouts>().toBeNever()
expectTypeOf<keyof Locales>().toBeNever()
// Without declared locales, a locale is any string.
expectTypeOf<Locale>().toEqualTypeOf<string>()
expectTypeOf<SessionValues>().toEqualTypeOf<SessionData & Record<string, unknown>>()
expectTypeOf<SearchValue>().toEqualTypeOf<string | number | boolean>()

// UnknownRoute: what a misspelled id gets, with the id in it.
expectTypeOf<UnknownRoute<'/nope'>>().toEqualTypeOf<{
  'unknown route': '/nope'
  data: never
  params: never
  search: never
  url: URL
}>()

// DataPageProps, DataLayoutProps, RoutePageProps, RouteLayoutProps.
expectTypeOf<DataPageProps<{ a: 1 }>['data']>().toEqualTypeOf<{ a: 1 }>()
expectTypeOf<DataPageProps['form']>().toBeUnknown()
expectTypeOf<DataLayoutProps<{ a: 1 }>>().toExtend<DataPageProps<{ a: 1 }>>()
expectTypeOf<DataLayoutProps>().toHaveProperty('children').toEqualTypeOf<main.JSX.Element>()
expectTypeOf<RoutePageProps<'/x'>['url']>().toEqualTypeOf<URL>()
expectTypeOf<RoutePageProps<'/x'>['params']>().toBeNever()
expectTypeOf<RouteLayoutProps<'/x'>['children']>().toEqualTypeOf<main.JSX.Element>()

// Matching: compiled patterns, a matcher of route definitions, and paths built back from params.
expectTypeOf(compilePattern('/a/[b]')).toEqualTypeOf<{
  regex: RegExp
  keys: string[]
  score: number[]
  slots: number[]
}>()
expectTypeOf(createMatcher).parameter(0).toEqualTypeOf<readonly RouteDef[]>()
expectTypeOf(createMatcher([])).toEqualTypeOf<(pathname: string) => Match | null>()
expectTypeOf<Match>().toEqualTypeOf<{ route: RouteDef; params: Params }>()
expectTypeOf(createPrefixMatcher('/docs')).toEqualTypeOf<(pathname: string) => boolean>()
expectTypeOf(buildPath).toEqualTypeOf<(pattern: string, params: Params) => string>()
// @ts-expect-error params are strings
buildPath('/a/[b]', { b: 1 })
expectTypeOf(fileFor).toEqualTypeOf<(path: string, isPage?: boolean) => string>()
expectTypeOf(searchString).toEqualTypeOf<(search?: Record<string, unknown>) => string>()

// RouteDef and the modules it holds.
expectTypeOf<RouteDef>().toExtend<{ id: string; pattern: string; layouts: LayoutModule[] }>()
expectTypeOf<RouteDef['page']>().toEqualTypeOf<PageModule | undefined>()
expectTypeOf<RouteDef['endpoint']>().toEqualTypeOf<EndpointModule | undefined>()
expectTypeOf<RouteDef['loading']>().toEqualTypeOf<LoadingModule | undefined>()
expectTypeOf<RouteDef['error']>().toEqualTypeOf<Boundary | undefined>()
expectTypeOf<PageModule['revalidate']>().toEqualTypeOf<Revalidate | undefined>()
expectTypeOf<PageModule['before']>().toEqualTypeOf<readonly Before[] | undefined>()
expectTypeOf<EndpointModule['GET']>().toEqualTypeOf<EndpointHandler | undefined>()
expectTypeOf<EndpointModule['after']>().toEqualTypeOf<readonly After[] | undefined>()
expectTypeOf<LayoutModule['guard']>().toEqualTypeOf<Guard | undefined>()
// The browser build sorts every option of a page and of a layout into server or browser code: a new one is an error here.
expectTypeOf<keyof typeof ROUTE_EXPORTS>().toEqualTypeOf<keyof PageModule | keyof LayoutModule>()
// `docs`: what the API reference page says of a route file's operations, or of everything below a layout.
expectTypeOf<LayoutModule['docs']>().toEqualTypeOf<RouteDocs | undefined>()
expectTypeOf<EndpointModule['docs']>().toEqualTypeOf<RouteDocs | undefined>()
expectTypeOf<RouteDocs>().toEqualTypeOf<{
  group?: string
  order?: number
  description?: string
  hidden?: boolean
  status?: ApiStatus
  successor?: string
}>()
expectTypeOf<ApiStatus>().toEqualTypeOf<
  'live' | 'beta' | 'experimental' | 'deprecated' | 'retired'
>()
// @ts-expect-error a status is one of the five
export const badStatus: RouteDocs = { status: 'sunset' }
expectTypeOf<ErrorModule['default']>().toEqualTypeOf<(props: ErrorProps) => main.JSX.Element>()
expectTypeOf<LoadingModule>().toEqualTypeOf<{ default: () => main.JSX.Element }>()
expectTypeOf<Boundary>().toEqualTypeOf<{ page: ErrorModule; layouts: LayoutModule[] }>()
expectTypeOf<Fallback>().toEqualTypeOf<{
  id?: string
  pattern: string
  layoutIds?: string[]
  error?: Boundary
  notFound?: Boundary
}>()
// @ts-expect-error a page module renders something
export const noDefault: PageModule = {}

// Hooks: a before hook goes on, answers or adds locals; an after hook may replace the response.
expectTypeOf<BeforeResult>().toEqualTypeOf<
  undefined | Response | HttpError | { locals: Partial<Locals> }
>()
// Hooks run past routing: their ctx has the matched route's id (a channel's path on a connection), never null.
// One type, not the intersection of two: TypeScript would pair each route id with every other, too many in a large app.
expectTypeOf<HookRequestContext['route']>().toEqualTypeOf<
  RouteInfo<string | `/_fyrqo/ch/${string}`>
>()
expectTypeOf<Omit<HookRequestContext, 'route'>>().toEqualTypeOf<Omit<RequestContext, 'route'>>()
expectTypeOf<HookRequestContext['route']['id']>().toBeString()
expectTypeOf<RequestContext['route']['id']>().toEqualTypeOf<string | null>()
expectTypeOf<Before>().parameter(0).toEqualTypeOf<HookRequestContext>()
expectTypeOf<After>().parameter(0).toEqualTypeOf<{ ctx: HookRequestContext; response: Response }>()
expectTypeOf(routed).toEqualTypeOf<(ctx: RequestContext) => HookRequestContext>()
// ctx.route: the id `href()` takes; a context named by a route has that route's id.
expectTypeOf<RouteInfo<'/blog/[slug]'>>().toEqualTypeOf<{ readonly id: '/blog/[slug]' }>()
expectTypeOf<RouteInfo['id']>().toEqualTypeOf<string | null>()
// @ts-expect-error a route id is a string
export type NumericRoute = RouteInfo<1>
declare const info: RouteInfo<'/a'>
// @ts-expect-error ctx.route is read-only
info.id = '/a'
export const addsUser: Before = () => ({ locals: { user: 'ada' } })
export const refuses: Before = (ctx) => (ctx.locals.user ? undefined : error(401))
export const sendsAway: Before = async (ctx) => (ctx.locals.user ? undefined : redirect('/login'))
// @ts-expect-error a before hook answers with a Response, not a string
export const answersText: Before = () => 'no'
// What before hooks return types ctx.locals: HookLocals joins what each adds, sync or async.
expectTypeOf<
  HookLocals<
    | (() => { locals: { user: string } })
    | (() => Promise<{ locals: { n: number } } | Response>)
    | (() => undefined)
  >
>().toEqualTypeOf<{ user: string } & { n: number }>()
expectTypeOf<HookLocals<() => undefined>>().toBeUnknown()
// sequence keeps them: one hook that adds both.
const both = sequence(
  () => ({ locals: { user: 'ada' } }),
  async () => ({ locals: { n: 1 } }),
)
expectTypeOf(both).parameter(0).toEqualTypeOf<HookRequestContext>()
expectTypeOf(both).returns.resolves.toEqualTypeOf<
  Response | { locals: { user: string } & { n: number } }
>()
expectTypeOf(both).toExtend<Before>()
expectTypeOf(sequence(addsUser, async () => undefined)).toExtend<Before>()
// @ts-expect-error a before hook answers with a Response, not a string
sequence(() => 'no')
// RouteLocals: what Locals declares plus what the hooks of a route add (none here: no routes, no src/hooks.ts).
expectTypeOf<RouteLocals>().toEqualTypeOf<Locals>()
expectTypeOf<RouteLocals<'/x'>>().toEqualTypeOf<Locals>()
expectTypeOf<RequestContext['locals']>().toEqualTypeOf<RouteLocals>()
expectTypeOf<keyof HooksFile>().toBeNever()
expectTypeOf(requestLocals).toEqualTypeOf<(seed?: Record<string, unknown>) => RouteLocals>()
expectTypeOf(requestLocals({ a: 1 })).toEqualTypeOf<RouteLocals>()
expectTypeOf(runBefore).parameters.toEqualTypeOf<
  [hooks: readonly Before[], ctx: HookRequestContext]
>()
expectTypeOf(runBefore).returns.toEqualTypeOf<Promise<Response | undefined>>()
expectTypeOf(runAfter).returns.toEqualTypeOf<Promise<Response>>()
expectTypeOf(runAfter).parameters.toEqualTypeOf<
  [hooks: readonly After[], ctx: HookRequestContext, response: Response]
>()
// background keeps the hook's parameters and returns nothing.
expectTypeOf(background((_ctx: RequestContext, n: number) => n)).toEqualTypeOf<
  (ctx: RequestContext, n: number) => undefined
>()

// Render options: prerender, revalidate and Cache-Control.
expectTypeOf<Prerender>().toEqualTypeOf<
  boolean | { entries?: () => Params[] | Promise<Params[]> }
>()
expectTypeOf<Revalidate>().toEqualTypeOf<number | RevalidateOptions>()
expectTypeOf<RevalidateOptions>().toEqualTypeOf<{
  after?: number
  every?: number
  stale?: number | false
  tags?: readonly string[]
  query?: readonly string[]
}>()
expectTypeOf<RevalidateRule>().toEqualTypeOf<{
  fresh: number
  stale: number
  every?: number
  tags: readonly string[]
  query?: readonly string[]
}>()
expectTypeOf<CacheHeader>().toEqualTypeOf<string | false | CacheDirectives>()
expectTypeOf<CacheDirectives>().toHaveProperty('sMaxAge').toEqualTypeOf<number | undefined>()
// @ts-expect-error `true` is no Cache-Control
export const badCache: CacheHeader = true
expectTypeOf(cacheControlOf).toEqualTypeOf<(cache: CacheHeader | undefined) => string | undefined>()
expectTypeOf(cacheHeaderOf).toEqualTypeOf<(v: unknown) => CacheHeader | undefined>()
expectTypeOf(revalidateOf).toEqualTypeOf<(v: unknown) => RevalidateOptions | undefined>()
expectTypeOf(revalidateRule).toEqualTypeOf<
  (revalidate: Revalidate | undefined, defaultStale: number | false) => RevalidateRule | undefined
>()
expectTypeOf(derivedCacheControl).toEqualTypeOf<(rule: RevalidateRule) => string>()
expectTypeOf(prerenderEntries).returns.toEqualTypeOf<
  (() => Params[] | Promise<Params[]>) | undefined
>()

// hostPlatform: what the host passed, typed as the app's Platform.
expectTypeOf(hostPlatform).toEqualTypeOf<(platform: unknown) => Platform>()
// What Fyrqo's servers pass is there without a declaration. None of it is certain: another host passes its own.
expectTypeOf<Platform['clientAddress']>().toEqualTypeOf<string | undefined>()
expectTypeOf<Platform['requestId']>().toEqualTypeOf<string | undefined>()
// `ctx.path` in every hook and handler, `handle` too: read, never set.
expectTypeOf<RequestContext['path']>().toEqualTypeOf<string>()
expectTypeOf<HookContext['path']>().toEqualTypeOf<string>()
expectTypeOf<Platform['trace']>().toEqualTypeOf<{ traceparent: string } | undefined>()

// Route rules (RFC 0019 §7): the same keys at every level; `null` turns one off.
expectTypeOf<Rules['timeout']>().toEqualTypeOf<number | string | null | undefined>()
expectTypeOf<Rules['bodyLimit']>().toEqualTypeOf<number | null | undefined>()
expectTypeOf<{
  rateLimit: { limit: 5; window: 60; key: 'session' }
  cors: false
  cache: null
}>().toExtend<Rules>()
// @ts-expect-error: not a rule
expectTypeOf<{ cach: 'no-store' }>().toExtend<Rules>()
expectTypeOf<NonNullable<PageModule['rules']>>().toEqualTypeOf<Rules>()
// ctx.tls: the verified client certificate of a mutual-TLS connection (RFC 0031), undefined without one.
expectTypeOf<RequestContext['tls']>().toEqualTypeOf<TlsInfo>()
expectTypeOf<TlsInfo['peer']>().toEqualTypeOf<TlsPeer | undefined>()
expectTypeOf<TlsPeer>().toEqualTypeOf<{
  subject: string
  sans: string[]
  fingerprint256: string
  notAfter: string
}>()
export const setPeer = (ctx: RequestContext): void => {
  // @ts-expect-error read-only: the connection's, not the handler's
  ctx.tls.peer = undefined
}

// The config's rules: the built-in keys as everywhere, and those of plugins, which the config's own type can't name.
expectTypeOf<ConfigRules['cache']>().toEqualTypeOf<Rules['cache']>()
expectTypeOf<ConfigRules['tenant']>().toBeUnknown()
