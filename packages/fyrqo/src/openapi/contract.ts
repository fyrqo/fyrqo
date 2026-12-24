/**
 * Contract first (RFC 0019 §2): an endpoint's method, path and schemas in one module that holds nothing else, so
 * the server implements it, and islands, tests and other services import it.
 */
import type { RequestContext } from '#router'
import type { HttpError } from '#router/answers'
import type { ActionForm, AnswersJson } from './form.ts'
import type { HttpMethod } from './helpers.ts'
import {
  type OkBody,
  type Responses,
  type ResponseTypes,
  type RouteHandler,
  type RouteInput,
  type RouteSpec,
  type RouteTypes,
  type TypedRouteHandler,
  validated,
} from './route.ts'
import type { InferInput, SchemaSource } from './source.ts'

/** An endpoint's contract: `contract({ method, path, …schemas })`. */
export interface Contract<
  M extends HttpMethod = HttpMethod,
  Path extends string = string,
  P extends SchemaSource | undefined = SchemaSource | undefined,
  Q extends SchemaSource | undefined = SchemaSource | undefined,
  B extends SchemaSource | undefined = SchemaSource | undefined,
  Rs extends Responses = Responses,
> extends RouteSpec<P, Q, B, Rs> {
  readonly method: M
  /** A route id (`/api/users/[id]`) or OpenAPI path (`/api/users/{id}`). */
  readonly path: Path
  /** Types only: what a call sends and gets back. */
  readonly '~types'?: RouteTypes<P, Q, B, OkBody<Rs>, ResponseTypes<Rs>>
}

/** Declares an endpoint's contract. It holds only schemas, so it is safe to import anywhere. */
export function contract<
  const M extends HttpMethod,
  const Path extends string,
  P extends SchemaSource | undefined = undefined,
  Q extends SchemaSource | undefined = undefined,
  B extends SchemaSource | undefined = undefined,
  Rs extends Responses = Record<never, never>,
>(
  // Schemas only: hooks belong to the route that implements it (`route({ before, after })`), not to its callers.
  spec: Omit<RouteSpec<P, Q, B, Rs>, 'before' | 'after'> & { method: M; path: Path },
): Contract<M, Path, P, Q, B, Rs> {
  return spec
}

/** A response whose data, when it is typed (`json(…)`), is the contract's 2xx body. */
type Answer<Rs> = Response & { readonly '~data'?: () => OkBody<Rs> }

/** An endpoint that implements a contract: `export const GET = implement(getUser, async (ctx, input) => …)`. */
export interface ContractHandler<C extends Contract>
  extends TypedRouteHandler<unknown, unknown, unknown, unknown> {
  readonly contract: C
}

/** A page `action` that implements a contract: `form` is the fields' state, or what the handler returned. */
export interface ContractAction<C, B, T> extends RouteHandler {
  readonly contract: C
  /** Types only: the page's `form`. */
  readonly '~form'?: ActionForm<InferInput<B>, Exclude<T, Response | HttpError>>
}

/**
 * The server side of a contract: validated, typed input, and a response that must match the contract's 2xx body
 * (a `json()` of another type is a type error). The build checks the contract's method and path are the route's.
 * As a page `action`, invalid input renders the page again with typed `form.values` and `form.errors` (a 400), and
 * the handler may return data for the page. `(ctx: RequestContext<'/teams/[id]'>, input)` types `ctx.locals`.
 */
export function implement<
  M extends HttpMethod,
  Path extends string,
  P extends SchemaSource | undefined,
  Q extends SchemaSource | undefined,
  B extends SchemaSource | undefined,
  Rs extends Responses,
  C extends RequestContext = RequestContext,
>(
  c: Contract<M, Path, P, Q, B, Rs>,
  handler: (ctx: C, input: RouteInput<P, Q, B>) => Answer<Rs> | Promise<Answer<Rs>>,
): TypedRouteHandler<P, Q, B, OkBody<Rs>, ResponseTypes<Rs>> & {
  readonly contract: Contract<M, Path, P, Q, B, Rs>
}
export function implement<
  M extends HttpMethod,
  Path extends string,
  P extends SchemaSource | undefined,
  Q extends SchemaSource | undefined,
  B extends SchemaSource | undefined,
  Rs extends Responses,
  T,
  C extends RequestContext = RequestContext,
>(
  c: Contract<M, Path, P, Q, B, Rs>,
  handler: (ctx: C, input: RouteInput<P, Q, B>) => T | Promise<T>,
  // A `json()` answer is an endpoint's: as a page action, it would be sent instead of the page.
  ...json: AnswersJson<T> extends true ? [notAnAction: never] : []
): ContractAction<Contract<M, Path, P, Q, B, Rs>, B, T>
export function implement<
  M extends HttpMethod,
  Path extends string,
  P extends SchemaSource | undefined,
  Q extends SchemaSource | undefined,
  B extends SchemaSource | undefined,
  Rs extends Responses,
>(
  c: Contract<M, Path, P, Q, B, Rs>,
  handler: (ctx: RequestContext, input: RouteInput<P, Q, B>) => unknown,
): RouteHandler & { readonly contract: Contract<M, Path, P, Q, B, Rs> } {
  return Object.assign(validated(c, handler), { contract: c })
}
