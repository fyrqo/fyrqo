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
  type BackoffOptions,
  type Body,
  backoff,
  buildUrl,
  type CallOptions,
  type Client,
  type ClientOptions,
  type ClientRequest,
  type ClientSchemas,
  type Clients,
  createClient,
  createDataClient,
  type DataClient,
  type ErrorHook,
  type ErrorOf,
  type ErrorStatus,
  type Failure,
  type HttpMethod,
  isApiError,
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
  type SuccessStatus,
} from 'fyrqo/client'
import type * as openapi from 'fyrqo/openapi'

// What `fyrqo/openapi` re-exports is the same.
expectTypeOf(ApiError).toEqualTypeOf<typeof openapi.ApiError>()
expectTypeOf(buildUrl).toEqualTypeOf<typeof openapi.buildUrl>()
expectTypeOf(createClient).toEqualTypeOf<typeof openapi.createClient>()
expectTypeOf<RoutePaths>().toEqualTypeOf<openapi.RoutePaths>()
expectTypeOf<HttpMethod>().toEqualTypeOf<openapi.HttpMethod>()

// The generated tables: empty until `fyrqo sync`.
expectTypeOf<keyof ApiPaths>().toBeNever()
expectTypeOf<keyof ApiSchemas>().toBeNever()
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
