// Type tests of `fyrqo/test` (RFC 0020, RFC 0024). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { Session } from 'fyrqo'
import { type Signal, signal } from 'fyrqo'
import type { Client } from 'fyrqo/client'
import type { Job, Jobs } from 'fyrqo/jobs'
import type { RequestContext, SessionValues } from 'fyrqo/router'
import { defineStore, type Store } from 'fyrqo/store'
import {
  type App,
  type ContextJobs,
  type ContextOptions,
  cleanup,
  clock,
  createContext,
  duration,
  type HasJobs,
  html,
  hydrate,
  type JobRun,
  type LoadAppOptions,
  type LoadedApp,
  loadApp,
  type MockAnswer,
  type MockedFetch,
  type MockMatch,
  type MockRoutes,
  memoryFiles,
  memorySession,
  mockFetch,
  type Queries,
  type Rendered,
  type RouteContextOptions,
  render,
  runJobs,
  type SentJob,
  type SentJobs,
  type TestClient,
  type TestClientOptions,
  type TestContext,
  type TestSession,
  type TestStoreOptions,
  testClient,
  testStore,
  user,
  within,
} from 'fyrqo/test'

// loadApp: the app's handler, which runtime answers, its jobs and a close.
expectTypeOf(loadApp).parameter(0).toEqualTypeOf<string | undefined>()
expectTypeOf(loadApp).parameter(1).toEqualTypeOf<LoadAppOptions | undefined>()
expectTypeOf(loadApp()).toEqualTypeOf<Promise<LoadedApp>>()
expectTypeOf<LoadAppOptions['runtime']>().toEqualTypeOf<'ts' | 'rust' | undefined>()
// @ts-expect-error the runtimes are ts and rust
loadApp('.', { runtime: 'go' })
expectTypeOf<LoadedApp>().toBeCallableWith(new Request('http://x/'))
expectTypeOf<LoadedApp>().returns.toEqualTypeOf<Promise<Response>>()
expectTypeOf<LoadedApp['runtime']>().toEqualTypeOf<'ts' | 'rust'>()
expectTypeOf<LoadedApp['jobs']>().toEqualTypeOf<SentJobs>()
expectTypeOf<LoadedApp>().toExtend<AsyncDisposable>()
expectTypeOf<TestSession>().toEqualTypeOf<{
  cookie: string
  secret: string
  store?: 'cookie' | 'kv'
}>()

// testClient: the typed API client over an app, with a cookie jar and `as()`.
const handler = (request: Request) => new Response(request.url)
expectTypeOf(handler).toExtend<App>()
expectTypeOf<App['session']>().toEqualTypeOf<TestSession | undefined>()
expectTypeOf<{ fetch: (r: Request) => Promise<Response> }>().toExtend<App>()
// @ts-expect-error an app answers requests
expectTypeOf<{ handle: () => void }>().toExtend<App>()
type Paths = { '/api/a': { get: { response: { ok: true } } } }
const client = testClient<Paths>(handler)
expectTypeOf(testClient<Paths>(handler)).toEqualTypeOf<TestClient<Paths>>()
expectTypeOf<TestClient<Paths>>().toExtend<Client<Paths>>()
expectTypeOf(client.as).returns.toEqualTypeOf<TestClient<Paths>>()
expectTypeOf(client.cookies).toEqualTypeOf<Map<string, string>>()
expectTypeOf<TestClientOptions['followRedirects']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<TestClientOptions>().not.toHaveProperty('fetch')
expectTypeOf<TestClientOptions['session']>().toEqualTypeOf<Partial<TestSession> | undefined>()

// createContext: a request context to call a loader, action or endpoint with; params are inferred.
const ctx = createContext({ params: { slug: 'hello' } })
expectTypeOf(createContext({ params: { slug: 'hello' } })).toEqualTypeOf<
  TestContext<{ slug: string }>
>()
expectTypeOf(ctx.params).toEqualTypeOf<{ slug: string }>()
expectTypeOf(createContext().params).toEqualTypeOf<Record<string, never>>()
expectTypeOf<TestContext>().toExtend<Omit<RequestContext, 'jobs'>>()
expectTypeOf<TestContext['responseHeaders']>().toEqualTypeOf<Headers>()
expectTypeOf<TestContext['deferred']>().toEqualTypeOf<Promise<unknown>[]>()
expectTypeOf(ctx.jobs.sent).returns.toEqualTypeOf<Promise<SentJob[]>>()
expectTypeOf<ContextOptions['body']>().toEqualTypeOf<
  BodyInit | Record<string, unknown> | unknown[] | undefined
>()
expectTypeOf<ContextOptions<{ id: string }>['params']>().toEqualTypeOf<{ id: string } | undefined>()
expectTypeOf<ContextOptions['jobs']>().toEqualTypeOf<ContextJobs | undefined>()
// By its route: no app's routes are declared here (`test/cli/fixtures/typed-app` has some), so nothing fits.
expectTypeOf<RouteContextOptions<never>['route']>().toBeNever()
expectTypeOf<RouteContextOptions<never>['cookies']>().toEqualTypeOf<ContextOptions['cookies']>()
// @ts-expect-error params are strings
createContext({ params: { id: 1 } })

// A test names the part of the platform it needs, and a declaration of it is not necessary.
createContext({ platform: { env: { API_URL: 'https://api.test' } } })
// `ctx.path` of a page's address in another language.
expectTypeOf(createContext({ url: '/es/precios', path: '/pricing' }).path).toEqualTypeOf<string>()
expectTypeOf(createContext({ platform: { clientAddress: '192.0.2.1' } }).platform).toEqualTypeOf<
  RequestContext['platform']
>()

// memorySession and memoryFiles: in-memory stand-ins.
expectTypeOf(memorySession({ user: 'ann' })).toEqualTypeOf<Session>()
expectTypeOf(memorySession).parameter(0).toEqualTypeOf<Partial<SessionValues> | undefined>()
expectTypeOf(memoryFiles()).toEqualTypeOf<RequestContext['files']>()

// Jobs in tests.
expectTypeOf<SentJob>().toEqualTypeOf<{
  id: string
  name: string
  payload: unknown
  runAt: number
  key?: string
  requestId?: string
}>()
expectTypeOf<SentJobs>().toEqualTypeOf<{
  sent(): Promise<SentJob[]>
  clear(): Promise<void>
}>()
expectTypeOf<HasJobs>().toEqualTypeOf<{ readonly jobs: SentJobs }>()
expectTypeOf(runJobs).toEqualTypeOf<(target?: HasJobs) => Promise<JobRun[]>>()
expectTypeOf<JobRun>().toExtend<{ id: string; name: string; attempt: number }>()
expectTypeOf<JobRun['outcome']>().toEqualTypeOf<'done' | 'retry' | 'failed'>()
expectTypeOf<ContextJobs>().toEqualTypeOf<Jobs | Record<string, Job>>()
// @ts-expect-error runJobs takes what has jobs
runJobs({})

// clock and duration: move time; durations as text or milliseconds.
expectTypeOf(duration).toEqualTypeOf<(value: number | string) => number>()
expectTypeOf(clock.advance).toEqualTypeOf<(by: number | string) => void>()
expectTypeOf(clock.set).parameter(0).toEqualTypeOf<Date | number | string>()
expectTypeOf(clock.restore).toEqualTypeOf<() => void>()

// mockFetch: an app's own operations answer with their response type; other keys take anything.
expectTypeOf(mockFetch<Paths>({ 'GET /api/a': { ok: true } })).toEqualTypeOf<MockedFetch>()
expectTypeOf(mockFetch<Paths>({ 'https://other/x': 'any answer' })).toEqualTypeOf<MockedFetch>()
// @ts-expect-error the app's own operation answers with its response type
mockFetch<Paths>({ 'GET /api/a': { ok: 'no' } })
expectTypeOf<MockedFetch>().toEqualTypeOf<{ calls: Request[]; restore(): void }>()
expectTypeOf<MockMatch>().toEqualTypeOf<{ params: Record<string, string> }>()
expectTypeOf<MockAnswer<number>>().toEqualTypeOf<
  | Response
  | number
  | ((request: Request, match: MockMatch) => Response | number | Promise<Response | number>)
>()
expectTypeOf<MockRoutes<Paths>>()
  .toHaveProperty('GET /api/a')
  .toEqualTypeOf<MockAnswer<{ ok: true }> | undefined>()

// render, within, cleanup, user: DOM tests.
const rendered = render(() => 'hi')
expectTypeOf(render(() => 'hi')).toEqualTypeOf<Rendered>()
expectTypeOf<Rendered>().toExtend<Queries>()
expectTypeOf(rendered.container).toEqualTypeOf<HTMLElement>()
expectTypeOf<Queries['getByRole']>().toEqualTypeOf<
  (role: string, options?: { name?: string | RegExp }) => HTMLElement
>()
expectTypeOf(within).toEqualTypeOf<(root: Element) => Queries>()
expectTypeOf(cleanup).toEqualTypeOf<() => void>()
expectTypeOf(user.click).toEqualTypeOf<(el: Element) => Promise<void>>()
expectTypeOf(user.type).toEqualTypeOf<(el: Element, text: string) => Promise<void>>()
// @ts-expect-error a symbol is nothing to render
render(Symbol('x'))

// html and hydrate: a module's export rendered on the server (and hydrated).
expectTypeOf(html).toEqualTypeOf<
  (file: string, name: string, props?: Record<string, unknown>) => Promise<string>
>()
expectTypeOf(hydrate).returns.toEqualTypeOf<Promise<Rendered>>()

// testStore: a fresh instance of a store definition.
const counter = defineStore('counter', () => ({ count: signal(0) }))
expectTypeOf(testStore(counter)).toEqualTypeOf<Store<{ count: Signal<number> }>>()
expectTypeOf<TestStoreOptions['initial']>().toEqualTypeOf<Record<string, unknown> | undefined>()
// @ts-expect-error testStore takes a store definition
testStore({ count: 1 })
