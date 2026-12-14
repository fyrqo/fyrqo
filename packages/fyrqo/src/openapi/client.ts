/**
 * A typed client for the app's API: `createClient().get('/api/users/[id]', { params: { id } })`.
 * Endpoints are named by route id, typed from their `+server.ts` modules
 * (`.fyrqo/types/routes.d.ts`), or by OpenAPI path (`/api/users/{id}`, from
 * `.fyrqo/types/api.d.ts` when the OpenAPI document is on). Works in islands, separate
 * frontends (api mode) and Tauri apps.
 */
import {
  buildPath,
  type EndpointId,
  type RouteParams,
  type Routes,
  type SearchInput,
  searchString,
} from '#router'

/** Filled in by the generated `.fyrqo/types/api.d.ts`. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiPaths {}

/** Named schemas (`components.schemas`), filled in by the generated declarations. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiSchemas {}

export interface Operation {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  response: unknown
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

type Get<T, K> = K extends keyof T ? T[K] : never
/** `/api/users/[id]` → `/api/users/{id}` (as `openapiPath` does). */
type OpenApiPath<S extends string> = S extends `${infer A}[${infer K}]${infer B}`
  ? `${A}{${K extends `[${infer O}` ? O : K extends `...${infer R}` ? R : K}}${OpenApiPath<B extends `]${infer C}` ? C : B>}`
  : S
type HasKeys<T> = [keyof T] extends [never] ? false : string extends keyof T ? false : true

/** An endpoint function's operation: from `route()`'s types, else from the route and `json()`. */
type HandlerOp<R extends string, Fn> = Fn extends {
  readonly '~types'?: infer T
}
  ? [NonNullable<T>] extends [never]
    ? PlainOp<R, Fn>
    : NonNullable<T> extends { params: unknown; query: unknown; body: unknown; response: unknown }
      ? CallArgs<NonNullable<T>>
      : PlainOp<R, Fn>
  : PlainOp<R, Fn>
/** A `route()`'s or contract's types as the client takes them: only the parts it has. */
type CallArgs<T> = T extends { params: infer P; query: infer Q; body: infer B; response: infer Res }
  ? (HasKeys<P> extends true ? { params: P } : unknown) &
      (HasKeys<Q> extends true ? { query: Q } : unknown) &
      ([B] extends [undefined] ? unknown : { body: B }) & { response: Res } & (T extends {
        responses: infer Rs
      }
        ? { responses: Rs }
        : unknown)
  : never
type PlainOp<R extends string, Fn> = (HasKeys<RouteParams<R>> extends true
  ? { params: RouteParams<R> }
  : unknown) & {
  query: SearchInput<R>
  response: Fn extends (...a: never[]) => infer Ret
    ? Awaited<Ret> extends { readonly '~data'?: () => infer D }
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
 * The app's endpoints by route id, typed from their modules; when the OpenAPI document
 * describes the same path, its schema-derived types win.
 */
export type RoutePaths = {
  [R in EndpointId]: OpenApiPath<R> extends keyof ApiPaths
    ? ApiPaths[OpenApiPath<R>]
    : EndpointOps<R>
}
type PathsWith<P, M extends Method> = {
  [K in keyof P]: P[K] extends Record<M, Operation> ? K : never
}[keyof P] &
  string
type OpOf<P, K extends keyof P, M extends Method> = P[K] extends Record<M, infer O> ? O : never
type Args<O> = (O extends { params: infer X } ? { params: X } : { params?: undefined }) &
  (O extends { query: infer X } ? { query?: X } : { query?: undefined }) &
  (O extends { body: infer X } ? { body: X } : { body?: undefined }) & {
    headers?: HeadersInit
    signal?: AbortSignal
  }
type Res<O> = O extends { response: infer R } ? R : unknown

export interface ClientOptions {
  /** Origin and prefix, e.g. `https://api.example.com`. Default: the current origin. */
  baseUrl?: string
  headers?: HeadersInit
  fetch?: typeof fetch
}

/** A non-2xx answer; `problem` is the RFC 9457 body when the server sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: {
      title?: string
      detail?: string
      errors?: { path: string; message: string }[]
    } | null,
    readonly response: Response,
  ) {
    super(problem?.detail ?? problem?.title ?? `HTTP ${status}`)
    this.name = 'ApiError'
  }
}

/** Untyped calls (no `ApiPaths` yet, or `createClient<any>()`). */
type Loose = {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
  headers?: HeadersInit
  signal?: AbortSignal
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

/** `call(contract, args)`: the contract's method and path, typed by its schemas. */
type Call = <C extends Callable>(
  contract: C,
  ...args: CallOp<C> extends { params: unknown } | { body: unknown }
    ? [args: Args<CallOp<C>>]
    : [args?: Args<CallOp<C>>]
) => Promise<Res<CallOp<C>>>

export type Client<P> = 0 extends 1 & P
  ? // biome-ignore lint/suspicious/noExplicitAny: untyped calls return what the server sent.
    { [M in Method]: (path: string, args?: Loose) => Promise<any> } & { call: Call }
  : {
      [M in Method]: <K extends PathsWith<P, M>>(
        path: K,
        ...args: OpOf<P, K, M> extends { params: unknown } | { body: unknown }
          ? [args: Args<OpOf<P, K, M>>]
          : [args?: Args<OpOf<P, K, M>>]
      ) => Promise<Res<OpOf<P, K, M>>>
    } & { call: Call }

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
  const filled = path.includes('[')
    ? buildPath(
        path,
        Object.fromEntries(
          Object.entries(params)
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        ),
      )
    : path.replace(/\{([^{}]+)\}/g, (_m, k: string) => encodeURIComponent(String(params[k] ?? '')))
  return `${base.replace(/\/$/, '')}${filled}${searchString(query)}`
}

/** Creates the typed client. Paths are route ids (`/api/users/[id]`) or OpenAPI paths. */
export function createClient<P = ApiPaths & RoutePaths>(options?: ClientOptions): Client<P>
// One request per method, whatever the path: the types of `P` describe what the server answers, which the client
// can only send and hand back. What runs is the untyped client; the signature above is the typed view of it.
export function createClient<P>(options: ClientOptions = {}): Client<P> | UntypedClient {
  const f = options.fetch ?? globalThis.fetch.bind(globalThis)
  const base = options.baseUrl ?? (typeof location === 'undefined' ? '' : location.origin)
  const call =
    (method: string) =>
    async (
      path: string,
      args: {
        params?: Record<string, unknown>
        query?: Record<string, unknown>
        body?: unknown
        headers?: HeadersInit
        signal?: AbortSignal
      } = {},
    ) => {
      const headers = new Headers(options.headers)
      for (const [k, v] of new Headers(args.headers)) headers.set(k, v)
      headers.set('accept', 'application/json')
      const init: RequestInit = { method: method.toUpperCase(), headers }
      if (args.signal) init.signal = args.signal
      if (args.body !== undefined) {
        headers.set('content-type', 'application/json')
        init.body = JSON.stringify(args.body)
      }
      const res = await f(buildUrl(base, path, args.params, args.query), init)
      const type = res.headers.get('content-type') ?? ''
      const data = type.includes('json') ? await res.json() : await res.text()
      if (!res.ok) throw new ApiError(res.status, typeof data === 'object' ? data : null, res)
      return data
    }
  return {
    get: call('get'),
    post: call('post'),
    put: call('put'),
    patch: call('patch'),
    delete: call('delete'),
    call: (c: Callable, args?: Loose) => call(c.method)(c.path, args),
  }
}

export type * from './helpers.ts'
