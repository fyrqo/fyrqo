// Type tests of `fyrqo/server` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type * as jobs from 'fyrqo/jobs'
import type * as realtime from 'fyrqo/realtime'
import type * as router from 'fyrqo/router'
import {
  type After,
  type ApiStatus,
  type AuditSink,
  type Before,
  type BeforeResult,
  background,
  type CacheDirectives,
  type CacheEntry,
  type CacheHeader,
  type CacheStore,
  type CdnPurge,
  defer,
  type EndpointHandler,
  type EndpointId,
  endSessions,
  error,
  type FetchPublicInit,
  fetchPublic,
  type Handle,
  type HandleError,
  type HookContext,
  type HookLocals,
  type HookRequestContext,
  HttpError,
  href,
  type Init,
  type Jobs,
  json,
  kvSessionStore,
  memoryCache,
  memorySessionStore,
  notFound,
  type Platform,
  type Prerender,
  type Ready,
  type RequestContext,
  type Revalidate,
  type RevalidateOptions,
  type RouteDocs,
  type RouteId,
  type RouteInfo,
  type RouteLocals,
  type RouteParams,
  type RunningApp,
  redirect,
  revalidatePath,
  revalidateTag,
  runtime,
  type SearchParams,
  type ServerChannels,
  type SessionSettings,
  type SessionStore,
  sequence,
  sleep,
  type TlsInfo,
  type TlsPeer,
  type TypedResponse,
} from 'fyrqo/server'

// What `fyrqo/server` shares with `fyrqo/router` is the same.
expectTypeOf<CacheDirectives>().toEqualTypeOf<router.CacheDirectives>()
expectTypeOf<CacheHeader>().toEqualTypeOf<router.CacheHeader>()
expectTypeOf<ApiStatus>().toEqualTypeOf<router.ApiStatus>()
expectTypeOf<RouteDocs>().toEqualTypeOf<router.RouteDocs>()
expectTypeOf<EndpointHandler>().toEqualTypeOf<router.EndpointHandler>()
expectTypeOf<EndpointId>().toEqualTypeOf<router.EndpointId>()
expectTypeOf(href).toEqualTypeOf<typeof router.href>()
expectTypeOf<Platform>().toEqualTypeOf<router.Platform>()
expectTypeOf<TlsInfo>().toEqualTypeOf<router.TlsInfo>()
// `ctx.jobs` and `ctx.channels` by name, for a function of the app that hands them on.
expectTypeOf<Jobs>().toEqualTypeOf<jobs.Jobs>()
expectTypeOf<ServerChannels>().toEqualTypeOf<realtime.ServerChannels>()
expectTypeOf<TlsPeer>().toEqualTypeOf<router.TlsPeer>()
expectTypeOf<Prerender>().toEqualTypeOf<router.Prerender>()
expectTypeOf<RequestContext<{ id: string }>>().toEqualTypeOf<
  router.RequestContext<{ id: string }>
>()
expectTypeOf<Revalidate>().toEqualTypeOf<router.Revalidate>()
expectTypeOf<RevalidateOptions>().toEqualTypeOf<router.RevalidateOptions>()
expectTypeOf<RouteId>().toEqualTypeOf<router.RouteId>()
expectTypeOf<RouteParams<'/x'>>().toEqualTypeOf<router.RouteParams<'/x'>>()
expectTypeOf<SearchParams<'/x'>>().toEqualTypeOf<router.SearchParams<'/x'>>()
// The hook types and helpers, for src/hooks.ts (tested in router.test-d.ts).
expectTypeOf<Before>().toEqualTypeOf<router.Before>()
expectTypeOf<After>().toEqualTypeOf<router.After>()
expectTypeOf<BeforeResult>().toEqualTypeOf<router.BeforeResult>()
expectTypeOf<HookRequestContext>().toEqualTypeOf<router.HookRequestContext>()
expectTypeOf<HookLocals<() => { locals: { user: string } }>>().toEqualTypeOf<
  router.HookLocals<() => { locals: { user: string } }>
>()
expectTypeOf<RouteInfo<'/a'>>().toEqualTypeOf<router.RouteInfo<'/a'>>()
expectTypeOf<RouteLocals<'/x'>>().toEqualTypeOf<router.RouteLocals<'/x'>>()
expectTypeOf(background).toEqualTypeOf<typeof router.background>()
expectTypeOf(sequence).toEqualTypeOf<typeof router.sequence>()
expectTypeOf(sequence(() => ({ locals: { user: 'ada' } }))).returns.resolves.toEqualTypeOf<
  Response | { locals: { user: string } }
>()

// json: a Response that keeps its body's type, for the typed client.
const user = json({ id: 1, name: 'Ada' })
expectTypeOf(json({ id: 1, name: 'Ada' })).toEqualTypeOf<
  TypedResponse<{ id: number; name: string }>
>()
expectTypeOf(json).parameter(1).toEqualTypeOf<ResponseInit | undefined>()
expectTypeOf<TypedResponse<number>>().toExtend<Response>()
expectTypeOf<TypedResponse<number>['~data']>().toEqualTypeOf<(() => number) | undefined>()
expectTypeOf(user).toExtend<Response>()

// Errors and redirects: an HttpError carries its status; redirects take a redirect status only.
expectTypeOf(error(403)).toEqualTypeOf<HttpError>()
expectTypeOf(notFound()).toEqualTypeOf<HttpError>()
expectTypeOf(HttpError).constructorParameters.toEqualTypeOf<[status: number, message: string]>()
expectTypeOf<HttpError>().toHaveProperty('status').toEqualTypeOf<number>()
expectTypeOf<HttpError>().toExtend<Error>()
// Only an HttpError is one: a row with the same fields is data.
expectTypeOf<{ name: string; message: string; status: number }>().not.toExtend<HttpError>()
expectTypeOf(redirect('/login')).toEqualTypeOf<Response>()
expectTypeOf(redirect).parameter(1).toEqualTypeOf<301 | 302 | 303 | 307 | 308 | undefined>()
// @ts-expect-error 200 is no redirect
redirect('/', 200)
// @ts-expect-error the status is a number
error('403')

// defer and sleep: promises of the given value's type.
expectTypeOf(defer(Promise.resolve(1))).toEqualTypeOf<Promise<number>>()
expectTypeOf(sleep(10)).toEqualTypeOf<Promise<undefined>>()
expectTypeOf(sleep(10, 'x')).toEqualTypeOf<Promise<string>>()
// @ts-expect-error defer takes a promise
defer(1)

// runtime: the TS implementation's own type, whatever the Rust name.
expectTypeOf(runtime({ ts: (s: string) => s.length, rust: 'server::len' })).toEqualTypeOf<
  (s: string) => number
>()
// @ts-expect-error the Rust side is named
runtime({ ts: () => 1 })

// Hooks of src/hooks.ts.
// handle runs before the route: no params or search yet; `route` is the one that will answer, if any.
expectTypeOf<HookContext>().toEqualTypeOf<
  Omit<RequestContext, 'params' | 'search' | 'route'> & { route: RouteInfo }
>()
expectTypeOf<HookContext['route']['id']>().toEqualTypeOf<RouteInfo['id']>()
expectTypeOf<Handle>().parameter(0).toEqualTypeOf<{
  ctx: HookContext
  resolve: (ctx: HookContext) => Promise<Response>
}>()
expectTypeOf<Handle>().returns.toEqualTypeOf<Response | Promise<Response>>()
expectTypeOf<HandleError>()
  .parameter(0)
  .toHaveProperty('where')
  .toEqualTypeOf<
    'request' | 'stream' | 'regenerate' | 'error-page' | 'background' | 'channel' | 'job'
  >()
expectTypeOf<Init>().toEqualTypeOf<(input: { env: Record<string, unknown> }) => unknown>()
expectTypeOf<Ready>().toEqualTypeOf<(app: RunningApp) => unknown>()
expectTypeOf<Parameters<Ready>[0]['db']>().toHaveProperty('query')
expectTypeOf<AuditSink>().toEqualTypeOf<(event: router.AuditEvent) => unknown>()
// `cdn`: the app's own purge by tag, for any CDN; the tag header is optional.
expectTypeOf<CdnPurge['purge']>().toEqualTypeOf<(tags: readonly string[]) => Promise<void>>()
expectTypeOf<{ purge: () => Promise<void> }>().toExtend<CdnPurge>()
// @ts-expect-error a purge is asynchronous
expectTypeOf<{ purge: () => void }>().toExtend<CdnPurge>()
// @ts-expect-error a handle answers with a Response
export const noAnswer: Handle = () => 'ok'

// The response cache: entries, stores, and revalidation by path or tag.
expectTypeOf<CacheEntry>().toEqualTypeOf<{
  body: string
  status: number
  headers: [string, string][]
  time: number
}>()
expectTypeOf(memoryCache).toEqualTypeOf<(max?: number) => CacheStore>()
expectTypeOf<CacheStore['get']>().returns.toEqualTypeOf<
  CacheEntry | undefined | Promise<CacheEntry | undefined>
>()
expectTypeOf<CacheStore>().toHaveProperty('keys')
expectTypeOf(revalidatePath).toEqualTypeOf<(path: string) => Promise<void>>()
expectTypeOf(revalidateTag).toEqualTypeOf<(tag: string) => Promise<void>>()
// A store implemented by the app: sync or async methods.
export const syncStore: CacheStore = { get: () => undefined, set: () => {}, delete: () => {} }
// @ts-expect-error a store has `delete`
export const partialStore: CacheStore = { get: () => undefined, set: () => {} }

// All sessions of a person: the owner is a text, and a context needs no more than `kv` (a job has no session).
expectTypeOf(endSessions).parameter(1).toEqualTypeOf<string>()
expectTypeOf(endSessions).returns.toEqualTypeOf<Promise<void>>()
expectTypeOf<Pick<router.RequestContext, 'kv'>>().toExtend<Parameters<typeof endSessions>[0]>()
expectTypeOf<router.Session['regenerate']>().toEqualTypeOf<
  (options?: { owner?: string; others?: 'end' }) => Promise<void>
>()
expectTypeOf<router.Session['destroy']>().toEqualTypeOf<
  (options?: { everywhere?: boolean }) => void
>()
// @ts-expect-error a user without an id has no sessions to end
export const nobody = (ctx: router.RequestContext) => endSessions(ctx, undefined)

// Sessions: stores, and the settings a handler made in code takes.
expectTypeOf(memorySessionStore()).toEqualTypeOf<SessionStore>()
expectTypeOf(kvSessionStore).returns.toEqualTypeOf<SessionStore>()
expectTypeOf(kvSessionStore).parameter(1).toEqualTypeOf<string | undefined>()
expectTypeOf<SessionStore['get']>().toEqualTypeOf<
  (id: string) => Promise<router.SessionValues | null>
>()
expectTypeOf<SessionStore['set']>().parameter(2).toEqualTypeOf<{ ttl: number }>()
expectTypeOf<SessionSettings['store']>().toEqualTypeOf<'cookie' | 'kv' | SessionStore | undefined>()
expectTypeOf<SessionSettings>().toHaveProperty('maxAge').toEqualTypeOf<number | undefined>()
// @ts-expect-error a session store is cookie, kv, or the app's own
export const badSettings: SessionSettings = { store: 'redis' }

expectTypeOf(fetchPublic).parameter(0).toEqualTypeOf<string | URL>()
expectTypeOf(fetchPublic).parameter(1).toEqualTypeOf<FetchPublicInit | undefined>()
expectTypeOf(fetchPublic).returns.resolves.toEqualTypeOf<Response>()
expectTypeOf<keyof FetchPublicInit>().toEqualTypeOf<
  'method' | 'headers' | 'body' | 'redirect' | 'signal' | 'integrity'
>()
// @ts-expect-error a `Request` can say where a platform connects
void (() => fetchPublic(new Request('https://a.test')))
