// Type tests of `fyrqo/client`: the typed API client (RFC 0019, RFC 0020). Type-checked by `bun run typecheck`,
// never run. Here no app's paths are declared (`fyrqo sync` writes them into `ApiPaths`), so the client is typed
// with a table given by hand.
import { expectTypeOf } from 'bun:test'
import {
  ApiError,
  type ApiErrorOf,
  type ApiPaths,
  type ApiResult,
  type ApiSchemas,
  type AppPaths,
  type BackoffOptions,
  type Body,
  backoff,
  buildUrl,
  type CallOptions,
  type Client,
  type ClientCall,
  type ClientOptions,
  type ClientRequest,
  type ClientSchemas,
  type Clients,
  type ClientVerb,
  createClient,
  createDataClient,
  type DataClient,
  type ErrorHook,
  type ErrorOf,
  type ErrorStatus,
  type Failure,
  type HttpMethod,
  isApiError,
  isNetworkError,
  type Operation,
  type Params,
  type ProblemBody,
  type Query,
  type RequestHook,
  type RequestOf,
  type ResponseHook,
  type ResponseOf,
  type Result,
  type RetryContext,
  type RetryPolicy,
  type RoutePaths,
  type ServiceApi,
  type SuccessStatus,
} from 'fyrqo/client'
import type * as openapi from 'fyrqo/openapi'
import {
  contract,
  type Infer,
  implement,
  Problem,
  problem,
  route,
  type StandardSchemaV1,
  s,
  type,
} from 'fyrqo/openapi'
import { json, type RequestContext } from 'fyrqo/server'

// What `fyrqo/openapi` re-exports is the same.
expectTypeOf(ApiError).toEqualTypeOf<typeof openapi.ApiError>()
expectTypeOf(buildUrl).toEqualTypeOf<typeof openapi.buildUrl>()
expectTypeOf(createClient).toEqualTypeOf<typeof openapi.createClient>()
expectTypeOf<RoutePaths>().toEqualTypeOf<openapi.RoutePaths>()
expectTypeOf<HttpMethod>().toEqualTypeOf<openapi.HttpMethod>()

// The generated tables: empty until `fyrqo sync`.
expectTypeOf<keyof ApiPaths>().toBeNever()
expectTypeOf<keyof ApiSchemas>().toBeNever()
// The app's own paths, which a client has without a type argument: by route id first.
expectTypeOf<AppPaths>().toEqualTypeOf<RoutePaths & Omit<ApiPaths, keyof RoutePaths>>()
expectTypeOf(createClient()).toEqualTypeOf<Client<AppPaths>>()
expectTypeOf<ClientCall>().toEqualTypeOf<Client<AppPaths>['call']>()
expectTypeOf<ClientVerb<AppPaths, 'get'>>().toEqualTypeOf<Client<AppPaths>['get']>()
// Other services' APIs (`clients` in the config), by name: `createClient<Clients['billing']>()`, typed from each one's
// OpenAPI document (`.fyrqo/types/clients/<name>.d.ts`, tested with tsc in test/cli/clients.test.ts).
expectTypeOf<keyof Clients>().toBeNever()
expectTypeOf<keyof ClientSchemas>().toBeNever()
expectTypeOf<Operation>().toEqualTypeOf<{
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  response: unknown
}>()

type Paths = {
  '/api/a/{id}': {
    get: {
      params: { id: string }
      query: { q?: string }
      response: { ok: true }
      responses: { 200: { ok: true }; 404: { title: string } }
    }
    post: { params: { id: string }; body: { name: string }; response: { id: number } }
  }
  '/api/list': { get: { response: string[] } }
}

// Calls: path params and bodies are required where the operation has them; responses are typed.
const api = createClient<Paths>({ baseUrl: 'https://example.com' })
expectTypeOf(createClient<Paths>()).toEqualTypeOf<Client<Paths>>()
expectTypeOf<Client<Paths>>().toHaveProperty('call')
expectTypeOf<keyof Client<Paths>>().toEqualTypeOf<
  'get' | 'post' | 'put' | 'patch' | 'delete' | 'call'
>()
expectTypeOf(api.get('/api/list')).toEqualTypeOf<Promise<string[]>>()
expectTypeOf(api.post('/api/a/{id}', { params: { id: '1' }, body: { name: 'x' } })).toEqualTypeOf<
  Promise<{ id: number }>
>()
// @ts-expect-error no such path
api.get('/api/nope')
// @ts-expect-error `/api/list` has no POST
api.post('/api/list')
// @ts-expect-error the body is required
api.post('/api/a/{id}', { params: { id: '1' } })
// @ts-expect-error the query is the operation's
api.get('/api/a/{id}', { params: { id: '1' }, query: { page: 1 } })
// With `throw: false`, a result instead of a throw: the declared error bodies are typed.
const result = await api.get('/api/a/{id}', { params: { id: '1' }, throw: false })
if (!result.ok && result.status === 404)
  expectTypeOf(result.problem).toEqualTypeOf<{ title: string }>()
if (result.ok) expectTypeOf(result.data).toEqualTypeOf<{ ok: true }>()

// The untyped client (`Client<any>`) answers what the server sent: a known escape, RFC 0020.
// biome-ignore lint/suspicious/noExplicitAny: the untyped client is the case under test
expectTypeOf(createClient<any>().get('/anything')).toEqualTypeOf<Promise<any>>()

// Options, hooks and retries.
expectTypeOf<ClientOptions['fetch']>().toEqualTypeOf<typeof fetch | undefined>()
expectTypeOf<ClientOptions['onRequest']>().toEqualTypeOf<
  RequestHook | readonly RequestHook[] | undefined
>()
expectTypeOf<ClientOptions['onResponse']>().toEqualTypeOf<
  ResponseHook | readonly ResponseHook[] | undefined
>()
expectTypeOf<ClientOptions['onError']>().toEqualTypeOf<
  ErrorHook | readonly ErrorHook[] | undefined
>()
expectTypeOf<ClientOptions['retry']>().toEqualTypeOf<RetryPolicy | undefined>()
expectTypeOf<CallOptions>().toEqualTypeOf<{
  headers?: HeadersInit
  signal?: AbortSignal
  timeout?: number
  retry?: RetryPolicy | false
}>()
expectTypeOf<ClientRequest>().toEqualTypeOf<{
  url: string
  init: RequestInit & { method: string; headers: Headers }
  attempt: number
}>()
expectTypeOf<RequestHook>().toEqualTypeOf<(request: ClientRequest) => unknown>()
expectTypeOf<ErrorHook>().toEqualTypeOf<(error: unknown, request: ClientRequest) => unknown>()
expectTypeOf<ResponseHook>().parameters.toEqualTypeOf<
  [response: Response, request: ClientRequest]
>()
// @ts-expect-error a response hook returns a Response or nothing
export const badHook: ResponseHook = () => 'x'
expectTypeOf(backoff).toEqualTypeOf<(options?: BackoffOptions) => RetryPolicy>()
expectTypeOf<RetryPolicy>().toEqualTypeOf<(failure: RetryContext) => number | undefined>()
expectTypeOf<RetryContext>().toEqualTypeOf<{
  attempt: number
  method: string
  headers: Headers
  response: Response | undefined
  error: unknown
}>()
expectTypeOf<BackoffOptions['statuses']>().toEqualTypeOf<readonly number[] | undefined>()

// buildUrl fills `{name}` (or `[name]`) and adds the query.
expectTypeOf(buildUrl).toEqualTypeOf<
  (
    base: string,
    path: string,
    params?: Record<string, unknown>,
    query?: Record<string, unknown>,
  ) => string
>()

// Statuses and problems.
expectTypeOf<ErrorStatus>().toExtend<number>()
expectTypeOf<Extract<ErrorStatus, 200 | 302 | 599>>().toEqualTypeOf<302 | 599>()
expectTypeOf<Extract<SuccessStatus, 200 | 302 | 299>>().toEqualTypeOf<200 | 299>()
expectTypeOf<404>().toExtend<ErrorStatus>()
expectTypeOf<201>().toExtend<SuccessStatus>()
// @ts-expect-error 200 is no error
expectTypeOf<200>().toExtend<ErrorStatus>()
expectTypeOf<ProblemBody>().toExtend<{ title?: string; status?: number; detail?: string }>()
type Op = Paths['/api/a/{id}']['get']
expectTypeOf<Extract<Failure<Op>, { status: 404 }>>().toEqualTypeOf<{
  status: 404
  problem: { title: string }
}>()
expectTypeOf<Extract<Result<Op, 'data'>, { ok: true }>['data']>().toEqualTypeOf<'data'>()

// ApiError and isApiError: typed by status when the route is named.
expectTypeOf<ApiError>().toExtend<Error>()
expectTypeOf<ApiError['status']>().toEqualTypeOf<number>()
expectTypeOf<ApiError['problem']>().toEqualTypeOf<ProblemBody | null>()
declare const thrown: unknown
if (isApiError(thrown)) expectTypeOf(thrown).toEqualTypeOf<ApiError>()
// `instanceof` knows the class, not what the endpoint declares: no `any`.
if (thrown instanceof ApiError) {
  expectTypeOf(thrown.status).toEqualTypeOf<number>()
  expectTypeOf(thrown.problem).toEqualTypeOf<unknown>()
  if (isApiError<Post>(thrown)) expectTypeOf(thrown).toExtend<ApiErrorOf<Post>>()
}
// It leaves what is typed already as it is.
declare const known: ApiErrorOf<Post> | TypeError
if (known instanceof ApiError) expectTypeOf(known).toEqualTypeOf<ApiErrorOf<Post>>()
class ShopError extends ApiError {}
expectTypeOf(new ShopError(404, null, new Response())).toExtend<ApiError>()
expectTypeOf(isNetworkError).toEqualTypeOf<(error: unknown) => boolean>()
if (isApiError<Post>(thrown)) expectTypeOf(thrown).toEqualTypeOf<ApiErrorOf<Post>>()
expectTypeOf(isApiError).parameter(0).toBeUnknown()

// The helper types, from a contract (the same as from a route id once routes are declared).
interface Post {
  readonly method: 'GET'
  readonly path: '/api/posts/{id}'
  readonly '~types'?: {
    params: { id: string }
    query: { full?: boolean }
    body: undefined
    response: { title: string }
    responses: { 200: { title: string }; 404: { title: string } }
  }
}
expectTypeOf<Params<Post>>().toEqualTypeOf<{ id: string }>()
expectTypeOf<Query<Post>>().toEqualTypeOf<{ full?: boolean }>()
expectTypeOf<Body<Post>>().toBeUndefined()
expectTypeOf<ResponseOf<Post>>().toEqualTypeOf<{ title: string }>()
expectTypeOf<ResponseOf<Post, 404>>().toEqualTypeOf<{ title: string }>()
expectTypeOf<RequestOf<Post>>().toEqualTypeOf<{
  params: { id: string }
  query: { full?: boolean }
  body: undefined
  headers: Headers
}>()
expectTypeOf<ErrorOf<Post>>().toEqualTypeOf<{ status: 404; problem: { title: string } }>()
expectTypeOf<Extract<ApiResult<Post>, { ok: true }>['data']>().toEqualTypeOf<{ title: string }>()
expectTypeOf<ApiErrorOf<Post>>().toExtend<ApiError>()

type DataPaths = {
  '/notes': {
    get: { response: { items: number[]; next: string | null } }
    post: { body: { note: File }; response: string }
  }
  '/events': { get: { response: AsyncIterable<number> } }
}
const typedData = createDataClient<DataPaths>()
expectTypeOf(createDataClient<DataPaths>()).toEqualTypeOf<DataClient<DataPaths>>()
expectTypeOf<DataClient<DataPaths>>().toHaveProperty('pages')
expectTypeOf(typedData.pages('/notes')).toEqualTypeOf<
  AsyncIterable<{ items: number[]; next: string | null }>
>()
expectTypeOf(typedData.post('/notes', { body: { note: new Blob() } })).toEqualTypeOf<
  Promise<string>
>()
expectTypeOf(typedData.get('/events')).toEqualTypeOf<Promise<AsyncIterable<number>>>()
// @ts-expect-error Only cursor pages can be iterated by pages().
typedData.pages('/events')
// @ts-expect-error A JSON-only transport cannot decode events.
createClient<DataPaths>().get('/events')
// @ts-expect-error A JSON-only transport cannot upload a file.
createClient<DataPaths>().post('/notes', { body: { note: new File([], 'n') } })

// What a call sends is what the schemas take: a default may be left out, a transform is still to come.
declare const booking: StandardSchemaV1<
  { day: string; seats?: string | undefined },
  { day: Date; seats: number }
>
const search = route(
  { query: s.object({ q: s.string(), limit: s.integer().default(10) }) },
  async (_ctx, { query }) => {
    expectTypeOf(query).toEqualTypeOf<{ q: string; limit: number }>()
    return json(query)
  },
)
const save = route(
  { body: s.object({ name: s.string(), role: s.enum(['admin', 'user']).default('user') }) },
  async (_ctx, { body }) => {
    expectTypeOf(body).toEqualTypeOf<{ name: string; role: 'admin' | 'user' }>()
    return json(body.role)
  },
)
const book = route({ body: booking, query: booking }, async (_ctx, { body }) => {
  expectTypeOf(body).toEqualTypeOf<{ day: Date; seats: number }>()
  return json(body.seats)
})
type Bookings = ServiceApi<{
  '/search': {
    params: Record<string, never>
    endpoint: { GET: typeof search; POST: typeof save }
  }
  '/book': { params: Record<string, never>; endpoint: { POST: typeof book } }
}>
const bookings = createClient<Bookings>()
bookings.get('/search', { query: { q: 'x' } })
bookings.get('/search', { query: { q: 'x', limit: 5 } })
// @ts-expect-error `q` is required: the server would answer 400
bookings.get('/search')
// @ts-expect-error there too
bookings.get('/search', { query: { limit: 5 } })
bookings.post('/search', { body: { name: 'x' } })
// @ts-expect-error a field without a default is required
bookings.post('/search', { body: { role: 'admin' } })
bookings.post('/book', { body: { day: '2026-12-24' }, query: { day: '2026-12-24', seats: '2' } })
// @ts-expect-error the schema takes a text, and makes the date of it
bookings.post('/book', { body: { day: new Date() }, query: { day: '2026-12-24' } })
// Types that the client knows less about: a body of any kind, and a query that is an interface.
interface Filter {
  day: string
}
// biome-ignore lint/suspicious/noExplicitAny: a body of any type is the case under test
const loose = route({ body: type<any>(), query: type<Filter>() }, async () => json(true))
const anything =
  createClient<
    ServiceApi<{ '/x': { params: Record<string, never>; endpoint: { PUT: typeof loose } } }>
  >()
expectTypeOf(
  anything.put('/x', { body: { free: 1 }, query: { day: 'today' } }),
).resolves.toEqualTypeOf<boolean>()
// @ts-expect-error the interface has no `at`
anything.put('/x', { body: 1, query: { at: 'x' } })
// The helper types name what the handler gets, and `RequestOf` what a call sends.
expectTypeOf<Body<typeof save>>().toEqualTypeOf<{ name: string; role: 'admin' | 'user' }>()
expectTypeOf<Query<typeof search>>().toEqualTypeOf<{ q: string; limit: number }>()
expectTypeOf<RequestOf<typeof book>['body']>().toEqualTypeOf<{
  day: string
  seats?: string | undefined
}>()

// A contract's endpoint is typed by route id too, also when it can answer `problem()`.
const getUser = contract({
  method: 'GET',
  path: '/users/[id]',
  params: s.object({ id: s.string() }),
  responses: { 200: s.object({ name: s.string() }), 404: Problem },
})
const found = implement(getUser, async (_ctx, { params }) =>
  params.id ? json({ name: params.id }) : problem(404),
)
const early = implement(getUser, async (_ctx, { params }) => {
  if (!params.id) return problem(404, { detail: 'No such user' })
  return json({ name: params.id })
})
const plain = async (ctx: RequestContext) => (ctx.params.id ? json({ name: 'x' }) : problem(404))
const typedPlain = route({}, plain)
type Users = ServiceApi<{
  '/users/[id]': {
    params: { id: string }
    endpoint: {
      GET: typeof found
      POST: typeof early
      PUT: typeof plain
      PATCH: typeof typedPlain
    }
  }
}>
const users = createClient<Users>()
const at = { params: { id: '1' } }
expectTypeOf(users.get('/users/[id]', at)).resolves.toEqualTypeOf<{ name: string }>()
expectTypeOf(users.post('/users/[id]', at)).resolves.toEqualTypeOf<{ name: string }>()
expectTypeOf(users.put('/users/[id]', at)).resolves.toEqualTypeOf<{ name: string }>()
expectTypeOf(users.patch('/users/[id]', at)).resolves.toEqualTypeOf<{ name: string }>()
const missing = await users.get('/users/[id]', { ...at, throw: false })
if (!missing.ok && missing.status === 404)
  expectTypeOf(missing.problem).toEqualTypeOf<Infer<typeof Problem>>()

// The same helpers for a route of another app (RFC 0055): its API, the route, and a method when it is not the default.
expectTypeOf<ResponseOf<Users, '/users/[id]'>>().toEqualTypeOf<{ name: string }>()
expectTypeOf<ResponseOf<Users, '/users/[id]', 'PUT'>>().toEqualTypeOf<{ name: string }>()
expectTypeOf<ResponseOf<Users, '/users/[id]', 404>>().toEqualTypeOf<Infer<typeof Problem>>()
expectTypeOf<ResponseOf<Users, '/users/[id]', 'POST', 404>>().toEqualTypeOf<Infer<typeof Problem>>()
expectTypeOf<Params<Users, '/users/[id]'>>().toEqualTypeOf<{ id: string }>()
expectTypeOf<Params<Users, '/users/[id]', 'PUT'>>().toEqualTypeOf<{ id: string }>()
expectTypeOf<Params<Bookings, '/book'>>().toEqualTypeOf<Record<string, never>>()
expectTypeOf<Query<Bookings, '/search'>>().toEqualTypeOf<{ q: string; limit: number }>()
expectTypeOf<Body<Bookings, '/search'>>().toEqualTypeOf<{ name: string; role: 'admin' | 'user' }>()
expectTypeOf<Body<Bookings, '/book', 'POST'>>().toEqualTypeOf<{ day: Date; seats: number }>()
expectTypeOf<RequestOf<Bookings, '/book', 'POST'>['body']>().toEqualTypeOf<{
  day: string
  seats?: string | undefined
}>()
expectTypeOf<ErrorOf<Users, '/users/[id]'>>().toEqualTypeOf<{
  status: 404
  problem: Infer<typeof Problem>
}>()
expectTypeOf<Extract<ApiResult<Users, '/users/[id]'>, { ok: true }>['data']>().toEqualTypeOf<{
  name: string
}>()
if (isApiError<Users, '/users/[id]'>(thrown) && thrown.status === 404)
  expectTypeOf(thrown.problem).toEqualTypeOf<Infer<typeof Problem>>()
if (isApiError<Users, '/users/[id]', 'POST'>(thrown))
  expectTypeOf(thrown).toEqualTypeOf<ApiErrorOf<Users, '/users/[id]', 'POST'>>()
// An API typed from its OpenAPI document names its paths as the document does.
expectTypeOf<ResponseOf<Paths, '/api/a/{id}'>>().toEqualTypeOf<{ ok: true }>()
expectTypeOf<ResponseOf<Paths, '/api/a/{id}', 404>>().toEqualTypeOf<{ title: string }>()
expectTypeOf<Body<Paths, '/api/a/{id}'>>().toEqualTypeOf<{ name: string }>()
// @ts-expect-error no such route
export type NoRoute = ResponseOf<Users, '/user/[id]'>
// @ts-expect-error the route has no DELETE
export type NoMethod = ResponseOf<Users, '/users/[id]', 'DELETE'>
// @ts-expect-error nor a GET, which is meant without a method
export type NoGet = ResponseOf<Bookings, '/book'>
// @ts-expect-error a body is of POST without a method, and the route has none
export type NoPost = Body<Paths, '/api/list'>
// @ts-expect-error no such route
isApiError<Users, '/user/[id]'>(thrown)
