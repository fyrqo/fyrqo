/**
 * Types for every part of a request and response, from one place (RFC 0019 §2): a route id
 * (`'/api/users/[id]'`), an OpenAPI path (`'/api/users/{id}'`), a contract (`typeof getUser`), a `route()`
 * handler (`typeof GET`), or a route of another app (`Services['api'], '/users/[id]'`). Types only: importing them
 * adds no bytes.
 */
import type { RouteParams, Routes } from '#router'
import type { ApiPaths, RoutePaths } from './client.ts'
import type { Result, Thrown } from './errors.ts'
import type { HttpMethod, MethodOf, RouteOf, RouteWith } from './named-route.ts'

export type { HttpMethod }

type Operations<E> = E extends keyof RoutePaths
  ? RoutePaths[E]
  : E extends keyof ApiPaths
    ? ApiPaths[E]
    : never

/**
 * One operation's types: a contract's or handler's own, else the endpoint's for the method `A`. With a route `A` of
 * the API `E`, that route's for `M`, which is `D` when it is left out.
 */
type Found<E, A, M = never, D extends HttpMethod = 'GET'> =
  A extends RouteOf<E>
    ? Get<E[A], Lowercase<([M] extends [never] ? D : M) & string>>
    : E extends { readonly '~types'?: infer T }
      ? NonNullable<T>
      : Get<Operations<E>, Lowercase<A & string>>
type Get<T, K> = K extends keyof T ? T[K] : never
/** An operation as its handler gets it: defaults filled in, transforms done. */
type Validated<O> = O extends { validated: infer T } ? T & Omit<O, keyof T | 'validated'> : O
type Op<E, A, M = never, D extends HttpMethod = 'GET'> = Validated<Found<E, A, M, D>>
/** An operation as a call sends it. */
type Sent<O> = O extends { input: infer I } ? I : O

type Field<O, K extends string, Else> = K extends keyof O ? O[K] : Else

/** The responses by status. */
type Responses<O> = Field<O, 'responses', Record<never, never>>

/** A route's params (the same for every method), or a contract's. */
export type Params<E, A extends HttpMethod | RouteOf<E> = 'GET', M extends MethodOf<E, A> = never> =
  A extends RouteOf<E>
    ? NonNullable<
        Field<
          E[A][[M] extends [never] ? keyof E[A] : keyof E[A] & Lowercase<M>],
          'params',
          Record<string, never>
        >
      >
    : E extends keyof Routes & string
      ? RouteParams<E>
      : Field<Op<E, A>, 'params', Record<string, never>>

/** The validated query of an operation. */
export type Query<
  E,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
> = Field<Op<E, A, M>, 'query', Record<string, never>>

/** The validated body of an operation, `undefined` without one. Of `POST`, without a method. */
export type Body<
  E,
  A extends HttpMethod | RouteWith<E, M, 'POST'> = 'POST',
  M extends MethodOf<E, A> = never,
> = Field<Op<E, A, M, 'POST'>, 'body', undefined>

/**
 * The body of a response: the 2xx one by default, or one status' (`ResponseOf<typeof createUser, 201>`,
 * `ResponseOf<'/api/users', 'POST', 201>`). For another app, its API and the route come first:
 * `ResponseOf<Services['api'], '/users/[id]'>`, `ResponseOf<Services['api'], '/users', 'POST', 201>`.
 */
export type ResponseOf<
  E,
  A extends HttpMethod | number | RouteWith<E, Exclude<B, number>> = 'GET',
  B extends number | MethodOf<E, A> = never,
  S extends number = never,
> =
  A extends RouteOf<E>
    ? Answer<Op<E, A, Exclude<B, number>>, Extract<B, number> | S>
    : A extends number
      ? Answer<Op<E, 'GET'>, A>
      : Answer<Op<E, A>, B>

/** The body for the status `S`, the 2xx one without it. */
type Answer<O, S> = [S] extends [never]
  ? Field<O, 'response', unknown>
  : S extends keyof Responses<O>
    ? Responses<O>[S]
    : never

/** The error answers an operation declares: `{ status: 404; problem: NotFound } | …`. */
export type ErrorOf<
  E,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
> = Refusals<Responses<Op<E, A, M>>>
type Refusals<Rs> = {
  [S in keyof Rs]: `${S & (number | string)}` extends `2${string}`
    ? never
    : { status: S; problem: Rs[S] }
}[keyof Rs]

/** Everything a call sends: a field with a default may be left out, and a transform is still to come. */
export interface RequestOf<
  E,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
> {
  params: Params<E, A, M>
  query: Field<Sent<Found<E, A, M>>, 'query', Record<string, never>>
  body: Field<Sent<Found<E, A, M>>, 'body', undefined>
  headers: Headers
}

/** What a call with `throw: false` resolves to: `{ ok: true; data } | { ok: false; status: 404; problem } | …`. */
export type ApiResult<
  E,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
> = Result<Op<E, A, M>, Field<Op<E, A, M>, 'response', unknown>>

/**
 * The `ApiError` a call can throw, a union narrowed by `status` (`isApiError<E>(e)` gives it, and for a route of
 * another app `isApiError<Services['api'], '/users/[id]'>(e)`).
 */
export type ApiErrorOf<
  E,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
> = Thrown<Op<E, A, M>>
