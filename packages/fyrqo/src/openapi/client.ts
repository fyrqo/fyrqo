/**
 * A typed client for the app's API: `createClient().get('/api/users/[id]', { params: { id } })`.
 * Endpoints are named by route id, typed from their `+server.ts` modules
 * (`.fyrqo/types/routes.d.ts`), or by OpenAPI path (`/api/users/{id}`, from
 * `.fyrqo/types/api.d.ts` when the OpenAPI document is on). Works in islands, separate
 * frontends (api mode) and Tauri apps.
 */

import { dropPrefetched } from '#config/prefetched'
import {
  buildPath,
  type EndpointId,
  type RouteParams,
  type Routes,
  type SearchInput,
  searchString,
} from '#router'
import { lost } from './connection.ts'
import { ApiError, type Result } from './errors.ts'
import type { RetryPolicy } from './retry.ts'
import type { WithoutProblem } from './route.ts'
import { eventStream, pages, upload } from './transfer.ts'

/** Filled in by the generated `.fyrqo/types/api.d.ts`. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiPaths {}

/** Named schemas (`components.schemas`), filled in by the generated declarations. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiSchemas {}

/**
 * The payload of each webhook the document lists (`api.webhooks`), by event name: `verifyWebhook<ApiWebhooks['order.paid']>`.
 * Filled in by the generated declarations.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiWebhooks {}

/**
 * Other services' APIs, by the name `clients` gives each in the config: `createClient<Clients['billing']>()`.
 * Filled in by `fyrqo sync` from each OpenAPI document (`.fyrqo/types/clients/<name>.d.ts`).
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Clients {}

/**
 * This repository's services (RFC 0031 §3), by the name `services` gives each in the config:
 * `createClient<Services['billing']>({ baseUrl })`. Filled in by `fyrqo sync` (`.fyrqo/types/services.d.ts`).
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Services {}

/** The named schemas of each client's document: `ClientSchemas['billing']['Invoice']`. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ClientSchemas {}

export interface Operation {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  response: unknown
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

type Get<T, K> = K extends keyof T ? T[K] : never
type HasKeys<T> = [keyof T] extends [never] ? false : string extends keyof T ? false : true

/** An endpoint function's operation: from `route()`'s types, else from the route and `json()`. */
type HandlerOp<R extends string, Fn> = Placed<TypedOp<Fn, PlainOp<R, Fn>>, RouteParams<R>>
/** An operation at its path, whose params `P` a call fills in: also when its `route()` has no schema for them. */
type Placed<O, P> = O extends { params: unknown } ? O : O & InPath<P>
/** The `params` of a call: none for a path without any, and optional where each of them is (`[[lang]]`). */
type InPath<P> =
  HasKeys<P> extends true
    ? Record<never, never> extends P
      ? { params?: P }
      : { params: P }
    : unknown
/** `route()`'s types, or those of the contract `Fn` implements; `Plain` otherwise. */
type TypedOp<Fn, Plain> = Fn extends { readonly '~types'?: infer T }
  ? OpOfTypes<NonNullable<T>, Plain>
  : Fn extends { readonly contract: { readonly '~types'?: infer T } }
    ? OpOfTypes<NonNullable<T>, Plain>
    : Plain
type OpOfTypes<T, Plain> = [T] extends [never]
  ? Plain
  : T extends { params: unknown; query: unknown; body: unknown; response: unknown }
    ? CallArgs<T>
    : Plain
/** A `route()`'s or contract's types as a call has them: the parts it sends, and what comes back. */
type CallArgs<T> = T extends { response: infer Res }
  ? Sent<T extends { input: infer I } ? I : T> & { response: Res; validated: T } & (T extends {
        responses: infer Rs
      }
        ? { responses: Rs }
        : unknown)
  : never
type Sent<I> = I extends { params: infer P; query: infer Q; body: infer B }
  ? InPath<P> &
      (Q extends Record<string, never>
        ? unknown
        : { query: unknown extends Q ? Record<string, unknown> : Q }) &
      (unknown extends B
        ? { body: B }
        : [B] extends [undefined]
          ? unknown
          : undefined extends B
            ? { body?: B }
            : { body: B })
  : never
type PlainOp<R extends string, Fn> = ParamsOp<RouteParams<R>, SearchInput<R>, Fn>
/** A plain handler's operation, from its params, its query and what it returns (`json()`'s data). */
type ParamsOp<P, Q, Fn> = InPath<P> & {
  query: Q
  response: Fn extends (...a: never[]) => infer Ret
    ? WithoutProblem<Awaited<Ret>> extends { readonly '~data'?: () => infer D }
      ? D
      : unknown
    : unknown
}

/** The operations of an endpoint route, keyed by client method. */
type EndpointOps<R extends string> = {
  [M in Method as Uppercase<M> extends keyof Get<Get<Routes, R>, 'endpoint'>
    ? M
    : never]: HandlerOp<R, Get<Get<Get<Routes, R>, 'endpoint'>, Uppercase<M>>>
}

/**
 * The app's endpoints by route id, typed from their modules: the same on every machine, whether or not a build has
 * written the OpenAPI document's types (`ApiPaths`, by `/api/users/{id}`) there.
 */
export type RoutePaths = { [R in EndpointId]: EndpointOps<R> }
/** Every path of the app's own API: a route id, or a path as its OpenAPI document spells it. */
export type AppPaths = RoutePaths & Omit<ApiPaths, keyof RoutePaths>
/**
 * One service's endpoints (RFC 0031 §3), by route id: `fyrqo sync` writes each service's routes (`params` and the
 * `endpoint` module) into `Services`, and this types them as the app's own endpoints are typed, from the same
 * `route()` schemas the service validates with.
 */
export type ServiceApi<T> = {
  [R in keyof T & string as Get<T[R], 'endpoint'> extends never ? never : R]: ServiceOps<T[R]>
}
/** The operations of one service endpoint, keyed by client method. */
type ServiceOps<E> = {
  [M in Method as Uppercase<M> extends keyof Get<E, 'endpoint'> ? M : never]: Placed<
    TypedOp<
      Get<Get<E, 'endpoint'>, Uppercase<M>>,
      ParamsOp<
        Get<E, 'params'>,
        ModuleQuery<Get<E, 'endpoint'>>,
        Get<Get<E, 'endpoint'>, Uppercase<M>>
      >
    >,
    Get<E, 'params'>
  >
}
/** What a module's `search` schema takes as a query; any query without one. */
type ModuleQuery<Mod> = Mod extends {
  search: { readonly '~standard': { readonly types?: infer T } }
}
  ? NonNullable<T> extends { readonly input: infer I }
    ? Partial<I>
    : Record<string, unknown>
  : Record<string, unknown>

type PathsWith<P, M extends Method> = {
  // By the method's name alone: to look at the operation, TypeScript would work out the types of every endpoint.
  [K in keyof P]: M extends keyof P[K] ? K : never
}[keyof P] &
  string
type OpOf<P, K extends keyof P, M extends Method> = P[K] extends Record<M, infer O> ? O : never

/** What one call may add, whatever the endpoint: these override the client's own. */
export interface CallOptions {
  headers?: HeadersInit
  /** Aborts the call (with the retries and the waits between them). */
  signal?: AbortSignal
  /** Milliseconds each try may take before it fails with a `TimeoutError` (`AbortSignal.timeout`). */
  timeout?: number
  /** When to try again (`backoff()`), or `false` for this call never to. */
  retry?: RetryPolicy | false
}
// A server File need not have a filename on the sending side. Only multipart fields widen.
type UploadField<T> = T extends File ? Blob : T
type UploadBody<T> = T extends object ? { [K in keyof T]: UploadField<T[K]> } : T
type UploadBodies<T> = { [K in keyof T]: UploadBody<T[K]> }
/** What a call takes: each part the operation has, required when the server would refuse a call without it. */
type Input<O> = ('params' extends keyof O ? Pick<O, keyof O & 'params'> : { params?: undefined }) &
  (O extends { query: infer X }
    ? Record<never, never> extends X
      ? { query?: X }
      : { query: X }
    : { query?: undefined }) &
  ('body' extends keyof O ? UploadBodies<Pick<O, keyof O & 'body'>> : { body?: undefined }) &
  CallOptions
/** A call that throws `ApiError` for an answer that isn't 2xx (the default). */
type Args<O> = Input<O> & { throw?: true }
/** A call that resolves to `{ ok, … }` whatever the status. */
type ResultArgs<O> = Input<O> & { throw: false }
type ArgList<O> = Record<never, never> extends Input<O> ? [args?: Args<O>] : [args: Args<O>]
type Res<O> = O extends { response: infer R } ? R : unknown

/** One try of a call, as the hooks see it: a hook may change `url` or `init` (`init.headers.set(…)`). */
export interface ClientRequest {
  /** The full URL, params and query filled in. */
  url: string
  /** What goes to `fetch`. */
  init: RequestInit & { method: string; headers: Headers }
  /** 0 for the first try, 1 for the first retry, and so on. */
  attempt: number
}

/** Runs before each try (auth tokens, tracing headers). */
export type RequestHook = (request: ClientRequest) => unknown
/** Runs on each answer before it is read; returning a `Response` replaces it. */
export type ResponseHook = (
  response: Response,
  request: ClientRequest,
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing keeps the response.
) => Response | void | Promise<Response | void>
/**
 * Runs once when a call fails, after its retries: an `ApiError`, a `TimeoutError`, a network error (`isNetworkError`).
 * The call waits for it, and fails with what it throws, if it throws.
 */
export type ErrorHook = (error: unknown, request: ClientRequest) => unknown

/**
 * Credentials for the operations that declare `security` (`credentials()` makes one): `add` runs before each try,
 * `challenge` on a 401, and says whether the call should go again once (nothing of the app ran), now with a credential.
 */
export interface ClientAuth {
  add(request: ClientRequest, operation: string): unknown
  challenge(response: Response, operation: string): boolean | Promise<boolean>
}

export interface ClientOptions {
  /** Origin and prefix, e.g. `https://api.example.com`. Default: the current origin. */
  baseUrl?: string
  headers?: HeadersInit
  /**
   * What each call hands to `fetch` beside its own parts: `{ credentials: 'include' }` sends the visitor's cookies to
   * another origin and takes those it sets. A hook sees it in `request.init`, and may change it for one call.
   */
  init?: Omit<RequestInit, 'method' | 'headers' | 'body' | 'signal'>
  fetch?: typeof fetch
  /** Milliseconds each try may take before it fails with a `TimeoutError` (`AbortSignal.timeout`). Default: none. */
  timeout?: number
  /** When to try a failed call again: `backoff()`, or a policy of your own. Default: never. */
  retry?: RetryPolicy
  /** Before each try, in order: set a token or a tracing header on `request.init.headers`. */
  onRequest?: RequestHook | readonly RequestHook[]
  /** On each answer, in order, before it is read: a hook may return another `Response`. */
  onResponse?: ResponseHook | readonly ResponseHook[]
  /** Once per failed call, after its retries. The call waits for them; what one throws is what the call fails with. */
  onError?: ErrorHook | readonly ErrorHook[]
  /**
   * Credentials for operations that declare `security`: `credentials((scheme) => token)`, asked for the scheme a 401
   * challenges. Later calls of that operation carry it from the start; the refused call goes again with it only when
   * the 401 is Fyrqo's own missing-credential problem, which comes before anything of the app runs. For the
   * visitor's session cookie, see `init`.
   */
  auth?: ClientAuth
}

/** Untyped calls (no `ApiPaths` yet, or `createClient<any>()`). */
type Loose = CallOptions & {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  throw?: boolean
}

/** The client as it runs: each method sends what it is given and returns what the server sent. */
interface UntypedClient extends Record<Method, (path: string, args?: Loose) => Promise<unknown>> {
  call(contract: Callable, args?: Loose): Promise<unknown>
}

/** A contract as `call` reads it: its method and path, and its types. */
interface Callable {
  readonly method: string
  readonly path: string
  readonly '~types'?: unknown
}
type CallOp<C> = C extends { readonly '~types'?: infer T } ? CallArgs<NonNullable<T>> : never

type JsonOnly<O> = O extends { response: AsyncIterable<unknown> }
  ? never
  : O extends { body?: infer B }
    ? unknown extends B
      ? unknown
      : [Extract<B | NonNullable<B>[keyof NonNullable<B>], Blob | FormData>] extends [never]
        ? unknown
        : never
    : unknown
/** `call(contract, args)`: the contract's method and path, typed by its schemas. */
export interface ClientCall<Data extends boolean = false> {
  <C extends Callable>(
    contract: C & (Data extends true ? unknown : JsonOnly<CallOp<C>>),
    args: ResultArgs<CallOp<C>>,
  ): Promise<Result<CallOp<C>, Res<CallOp<C>>>>
  <C extends Callable>(
    contract: C & (Data extends true ? unknown : JsonOnly<CallOp<C>>),
    ...args: ArgList<CallOp<C>>
  ): Promise<Res<CallOp<C>>>
}

/** One method of the client (`get`, `post`…): typed by the path's operation. */
export interface ClientVerb<P, M extends Method, Data extends boolean = false> {
  <K extends PathsWith<P, M>>(
    path: K & (Data extends true ? unknown : JsonOnly<OpOf<P, K, M>>),
    args: ResultArgs<OpOf<P, K, M>>,
  ): Promise<Result<OpOf<P, K, M>, Res<OpOf<P, K, M>>>>
  <K extends PathsWith<P, M>>(
    path: K & (Data extends true ? unknown : JsonOnly<OpOf<P, K, M>>),
    ...args: ArgList<OpOf<P, K, M>>
  ): Promise<Res<OpOf<P, K, M>>>
}

type Methods<P, Data extends boolean> = 0 extends 1 & P
  ? // biome-ignore lint/suspicious/noExplicitAny: untyped calls return what the server sent.
    { [M in Method]: (path: string, args?: Loose) => Promise<any> } & { call: ClientCall<Data> }
  : { [M in Method]: ClientVerb<P, M, Data> } & { call: ClientCall<Data> }

export type Client<P> = Methods<P, false>

type PagePath<P> = {
  [K in PathsWith<P, 'get'>]: Res<OpOf<P, K, 'get'>> extends {
    items: unknown[]
    next: string | null
  }
    ? K
    : never
}[PathsWith<P, 'get'>]
/** A client that can send files, iterate cursor pages and decode streamed events. */
export type DataClient<P> = Methods<P, true> & {
  pages<K extends PagePath<P>>(
    path: K,
    ...args: ArgList<OpOf<P, K, 'get'>>
  ): AsyncIterable<Res<OpOf<P, K, 'get'>>>
}

/**
 * Fills the path's params (`{name}` in an OpenAPI path, `[name]` in a route id) and appends the
 * query (arrays repeat the key).
 */
export function buildUrl(
  base: string,
  path: string,
  params: Record<string, unknown> = {},
  query: Record<string, unknown> = {},
): string {
  // `{name}`: `[^{}]`, not `[^}]`, or a run of `{` with no `}` is rescanned to the end from each one (quadratic).
  let filled: string
  if (path.includes('[')) {
    const values: Record<string, string> = Object.create(null)
    for (const [key, v] of Object.entries(params)) if (v != null) values[key] = String(v)
    filled = buildPath(path, values)
  } else
    filled = path.replace(/\{([^{}]+)\}/g, (_m, k: string) => {
      if (!Object.hasOwn(params, k) || params[k] == null)
        throw new TypeError(`Missing param "${k}" for ${path}`)
      return encodeURIComponent(String(params[k]))
    })
  if (filled.split('/').some((p) => p === '.' || p === '..'))
    throw new TypeError('A path parameter cannot be a dot segment')
  return `${base.replace(/\/$/, '')}${filled}${searchString(query)}`
}

async function read(response: Response): Promise<unknown> {
  if (!response.body) return
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  const json = type === 'application/json' || type?.endsWith('+json')
  if (!json && type && !type.startsWith('text/') && !type.endsWith('ndjson'))
    return response.ok ? response.blob() : null
  const text = await response.text()
  if (!text) return
  if (!json) return text
  try {
    return JSON.parse(text)
  } catch (e) {
    if (response.ok) throw e
    return null
  }
}

/** A deadline that can be detached from a successful event stream while keeping caller cancellation. */
function deadline(timeout: number | undefined, stream: boolean) {
  if (timeout === undefined) return
  const timer = AbortSignal.timeout(timeout)
  if (!stream) return { signal: timer }
  const controller = new AbortController()
  const abort = () => controller.abort(timer.reason)
  timer.addEventListener('abort', abort, { once: true })
  return { signal: controller.signal, stop: () => timer.removeEventListener('abort', abort) }
}

/** Waits `ms`, or fails with the signal's reason as soon as the caller aborts. */
const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })

/**
 * Creates the typed client. Paths are route ids (`/api/users/[id]`) or OpenAPI paths. `timeout`, `retry` and the
 * hooks apply to every call; a call's own `timeout` and `retry` win.
 */
export function createClient<P = AppPaths>(options?: ClientOptions): Client<P>
// One request per method, whatever the path: the types of `P` describe what the server answers, which the client
// can only send and hand back. What runs is the untyped client; the signature above is the typed view of it.
export function createClient<P>(options: ClientOptions = {}): Client<P> | UntypedClient {
  return transport(options)
}

/** Create the opt-in data client. JSON-only clients tree-shake the file, cursor and event code. */
export function createDataClient<P = AppPaths>(options?: ClientOptions): DataClient<P>
export function createDataClient<P>(options: ClientOptions = {}): DataClient<P> | UntypedClient {
  const accept = 'application/json, text/event-stream'
  const client = transport(
    { ...options, headers: { accept, ...plain(options.headers) } },
    upload,
    eventStream,
  )
  return Object.assign(client, {
    pages: (path: string, args: Loose = {}) => pages(client.get, path, args),
  })
}

/** Says that an operation is deprecated, unless `said` has it. Returns those it was said of. */
function warnDeprecated(
  response: Response,
  op: string,
  said: Set<string> | undefined,
): Set<string> | undefined {
  const deprecated = response.headers.get('deprecation')
  const sunset = response.headers.get('sunset')
  if ((!deprecated && !sunset) || said?.has(op)) return said
  const since =
    deprecated && /^@\d+$/.test(deprecated)
      ? new Date(Number(deprecated.slice(1)) * 1000).toJSON()
      : null
  console.warn(
    `[fyrqo] ${op} is deprecated${since ? ` since ${since}` : ''}${sunset ? `, and goes away ${sunset}` : ''} (Deprecation, Sunset)`,
  )
  return (said ?? new Set<string>()).add(op)
}

/** An answer that is not 2xx, before the types of the call say more. */
type Refused = { status: number; problem: unknown }

/** Headers by name, to put some over others. */
const plain = (headers?: HeadersInit) => Object.fromEntries(new Headers(headers))

function transport(
  options: ClientOptions,
  encode?: typeof upload,
  decode?: typeof eventStream,
): UntypedClient {
  const f = options.fetch ?? fetch
  const base = options.baseUrl ?? globalThis.location?.origin ?? ''
  const hooks = <T>(h: T | readonly T[] | undefined) => (h ? [h].flat() : [])
  const onRequest = hooks(options.onRequest)
  const onResponse = hooks(options.onResponse)
  const onError = hooks(options.onError)
  const { auth } = options
  /** Operations whose deprecation was said (outside production: made on first use, so a build drops it). */
  let warned: Set<string> | undefined
  const call =
    (method: string) =>
    async (path: string, args: Loose = {}): Promise<unknown> => {
      const headers = new Headers({
        accept: 'application/json',
        ...(args.body !== undefined && { 'content-type': 'application/json' }),
        ...plain(options.headers),
        ...plain(args.headers),
      })
      const body = encode?.(args.body, headers) ?? JSON.stringify(args.body)
      const url = buildUrl(base, path, args.params, args.query)
      const { signal: caller, timeout = options.timeout, retry = options.retry } = args
      const op = `${method} ${path}`
      let challenged401 = false
      for (let attempt = 0; ; attempt++) {
        const limit = deadline(timeout, !!decode)
        const timer = limit?.signal
        const signal = caller && timer ? AbortSignal.any([caller, timer]) : (caller ?? timer)
        const request: ClientRequest = {
          url,
          init: { ...options.init, method, headers: new Headers(headers) },
          attempt,
        }
        if (body !== undefined) request.init.body = body
        if (signal) request.init.signal = signal
        if (auth) await auth.add(request, op)
        for (const hook of onRequest) await hook(request)
        let response: Response | undefined
        let failure: unknown
        try {
          response = await f(request.url, request.init)
          for (const hook of onResponse) response = (await hook(response, request)) ?? response
        } catch (e) {
          // With an answer, a hook threw. The signal is asked, not the error: an app may abort with one of its own.
          if (!response && !signal?.aborted) lost.add(Object(e))
          response = undefined
          failure = e
        }
        let refused: Promise<unknown> | undefined
        // A 401 the `auth` now has a credential for: sent again, once, with it.
        if (auth && response?.status === 401 && !challenged401) {
          challenged401 = true
          // Read now: the time limit goes on while a sign-in dialog is open, and ends the body too.
          refused = read(response.clone())
          refused.catch(() => {})
          if (await auth.challenge(response, op)) {
            response.body?.cancel().catch(() => {})
            continue
          }
        }
        // Bundlers define `process.env.NODE_ENV`, so a production bundle drops this; Node scripts have it too, and a
        // page loaded without a bundler has no `process`: no warning there.
        if (typeof process === 'object' && process.env.NODE_ENV !== 'production' && response)
          warned = warnDeprecated(response, op, warned)
        // Read here, so that an answer that breaks off is a failed try, as one that never came.
        if (response?.ok)
          try {
            const stream = decode?.(response)
            if (stream) limit?.stop?.()
            const data = stream ?? (await read(response))
            if (method !== 'GET') dropPrefetched()
            if (args.throw !== false) return data
            return { ok: true, status: response.status, data, response }
          } catch (e) {
            failure = e
          }
        const wait =
          retry && !caller?.aborted
            ? retry({
                attempt: attempt + 1,
                method,
                headers: request.init.headers,
                response,
                error: failure,
              })
            : undefined
        if (wait !== undefined) {
          // The answer is dropped: free its connection.
          response?.body?.cancel().catch(() => {})
          await sleep(wait, caller)
          continue
        }
        if (response && !response.ok)
          try {
            const data = await (refused ?? read(response))
            const problem = typeof data === 'object' ? data : null
            failure = new ApiError<Refused>(response.status, problem, response)
          } catch (e) {
            failure = e
          }
        for (const hook of onError) await hook(failure, request)
        if (args.throw === false && failure instanceof ApiError)
          return { ok: false, status: failure.status, problem: failure.problem, response }
        throw failure
      }
    }
  return {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
    call: (c: Callable, args?: Loose) => call(c.method)(c.path, args),
  }
}

export { type AuthHook, type AuthScheme, credentials } from './auth.ts'
export { isNetworkError } from './connection.ts'
export {
  ApiError,
  type ErrorStatus,
  type Failure,
  isApiError,
  type ProblemBody,
  type Result,
  type SuccessStatus,
} from './errors.ts'
export type * from './helpers.ts'
export { type BackoffOptions, backoff, type RetryContext, type RetryPolicy } from './retry.ts'
