/**
 * Types for every part of a request and response, from one place (RFC 0019 §2): a route id
 * (`'/api/users/[id]'`), an OpenAPI path (`'/api/users/{id}'`), a contract (`typeof getUser`) or a `route()`
 * handler (`typeof GET`). Types only: importing them adds no bytes.
 */
import type { RouteParams, Routes } from '#router'
import type { ApiPaths, RoutePaths } from './client.ts'
import type { Result, Thrown } from './errors.ts'

/** The methods an endpoint answers. */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

type Operations<E> = E extends keyof RoutePaths
  ? RoutePaths[E]
  : E extends keyof ApiPaths
    ? ApiPaths[E]
    : never

/** One operation's types: a contract's or handler's own, else the endpoint's for `M`. */
type Found<E, M extends HttpMethod> = E extends { readonly '~types'?: infer T }
  ? NonNullable<T>
  : Lowercase<M> extends keyof Operations<E>
    ? Operations<E>[Lowercase<M>]
    : never
/** An operation as its handler gets it: defaults filled in, transforms done. */
type Validated<O> = O extends { validated: infer T } ? T & Omit<O, keyof T | 'validated'> : O
type Op<E, M extends HttpMethod> = Validated<Found<E, M>>
/** An operation as a call sends it. */
type Sent<O> = O extends { input: infer I } ? I : O

type Field<O, K extends string, Else> = K extends keyof O ? O[K] : Else

/** The responses by status. */
type Responses<O> = Field<O, 'responses', Record<never, never>>

/** A route's params (the same for every method), or a contract's. */
export type Params<E, M extends HttpMethod = 'GET'> = E extends keyof Routes & string
  ? RouteParams<E>
  : Field<Op<E, M>, 'params', Record<string, never>>

/** The validated query of an operation. */
export type Query<E, M extends HttpMethod = 'GET'> = Field<Op<E, M>, 'query', Record<string, never>>

/** The validated body of an operation, `undefined` without one. */
export type Body<E, M extends HttpMethod = 'POST'> = Field<Op<E, M>, 'body', undefined>

/**
 * The body of a response: the 2xx one by default, or one status' (`ResponseOf<typeof createUser, 201>`,
 * `ResponseOf<'/api/users', 'POST', 201>`).
 */
export type ResponseOf<
  E,
  A extends HttpMethod | number = 'GET',
  S extends number = never,
> = A extends number
  ? StatusBody<Op<E, 'GET'>, A>
  : A extends HttpMethod
    ? [S] extends [never]
      ? Field<Op<E, A>, 'response', unknown>
      : StatusBody<Op<E, A>, S>
    : never

type StatusBody<O, S extends number> = S extends keyof Responses<O> ? Responses<O>[S] : never

/** The error answers an operation declares: `{ status: 404; problem: NotFound } | …`. */
export type ErrorOf<E, M extends HttpMethod = 'GET'> = {
  [S in keyof Responses<Op<E, M>>]: `${S & (number | string)}` extends `2${string}`
    ? never
    : { status: S; problem: Responses<Op<E, M>>[S] }
}[keyof Responses<Op<E, M>>]

/** Everything a call sends: a field with a default may be left out, and a transform is still to come. */
export interface RequestOf<E, M extends HttpMethod = 'GET'> {
  params: Params<E, M>
  query: Field<Sent<Found<E, M>>, 'query', Record<string, never>>
  body: Field<Sent<Found<E, M>>, 'body', undefined>
  headers: Headers
}

/** What a call with `throw: false` resolves to: `{ ok: true; data } | { ok: false; status: 404; problem } | …`. */
export type ApiResult<E, M extends HttpMethod = 'GET'> = Result<
  Op<E, M>,
  Field<Op<E, M>, 'response', unknown>
>

/** The `ApiError` a call can throw, a union narrowed by `status` (`isApiError<E>(e)` gives it). */
export type ApiErrorOf<E, M extends HttpMethod = 'GET'> = Thrown<Op<E, M>>
