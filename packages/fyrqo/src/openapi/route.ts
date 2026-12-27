/**
 * `route(spec, handler)`: an endpoint with a described, validated input. Invalid requests get
 * an RFC 9457 `application/problem+json` 400 before the handler runs. The same spec feeds the
 * OpenAPI document and the typed client.
 */

import { lifecycleHeaders } from '#config/api'
import { SCHEMA_LARGE_BODY } from '#config/defaults-schema'
import { problemJson, statusTitle } from '#config/http'
import { given, type Maybe, whenHere } from '#config/maybe'
import {
  type After,
  type ApiStatus,
  type BeforeResult,
  type HookLocals,
  type HookRequestContext,
  type RequestContext,
  type Rules,
  routed,
} from '#router'
import { type HttpError, unlessError } from '#router/answers'
import { answerFor, type BodyRead, codecsOf } from '#router/codecs'
import { passAfter, passBefore } from '#router/hooks'
import { checkQuery, fields, formField, queryValues, repeated } from './fields.ts'
import { type FormInvalid, type FormOutcome, formState } from './form.ts'
import { multipart } from './multipart.ts'
import { s } from './schema.ts'
import {
  type Checked,
  checkedByLibrary,
  type InferInput,
  type InferSource,
  type Resolved,
  resolveSchema,
  type SchemaSource,
} from './source.ts'
import { uploads } from './upload.ts'
import type { Issue } from './validate.ts'

export interface ResponseSpec {
  description?: string
  schema?: SchemaSource
  /** Default: `application/json` (`application/problem+json` for the `Problem` schema). */
  contentType?: string
}

export type Responses = Partial<Record<number | 'default', SchemaSource | ResponseSpec>>

/**
 * A `responses` entry is a `ResponseSpec` when it has `schema` or `contentType`, or nothing but a `description`;
 * anything else is a schema (a JSON Schema object may have a `description` of its own).
 */
const isResponseSpec = (value: SchemaSource | ResponseSpec): value is ResponseSpec => {
  if ('~standard' in value) return false
  const keys = Object.keys(value)
  return (
    'schema' in value || 'contentType' in value || (keys.length === 1 && keys[0] === 'description')
  )
}

/** A `responses` entry as a `ResponseSpec`, whichever form it was written in. */
export function responseSpec(value: SchemaSource | ResponseSpec): ResponseSpec {
  if (isResponseSpec(value)) return value
  const schema: SchemaSource = value
  return { schema }
}

/**
 * The security schemes of `api.security`, by name: filled in by the generated `.fyrqo/types/security.d.ts`, so
 * `route({ security })` takes only their names.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface ApiSecuritySchemes {}

/** A name `route({ security })` takes: a scheme of `api.security`, any string before `fyrqo sync` has named them. */
export type SecurityName = [keyof ApiSecuritySchemes] extends [never]
  ? string
  : keyof ApiSecuritySchemes & string

/** A method's own `before` hook (`route({ before: [hook] }, …)`): it gets the validated, typed input too. */
export type MethodBefore<P, Q, B> = (
  ctx: HookRequestContext,
  input: RouteInput<P, Q, B>,
  // biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing goes on.
) => BeforeResult | void | Promise<BeforeResult | void>

export interface RouteSpec<
  P extends SchemaSource | undefined = undefined,
  Q extends SchemaSource | undefined = undefined,
  B extends SchemaSource | undefined = undefined,
  Rs extends Responses = Responses,
  H extends readonly MethodBefore<P, Q, B>[] = readonly MethodBefore<P, Q, B>[],
> {
  summary?: string
  description?: string
  tags?: string[]
  operationId?: string
  /**
   * Marks the operation deprecated in the document. A date (a `Date`, or ISO `'2026-12-01'`) also sends
   * `Deprecation: @<seconds>` (RFC 9745) on its answers, and the typed client warns in development.
   */
  deprecated?: boolean | Date | string
  /** When the operation goes away: a `Date` or ISO date, sent as the `Sunset` header (RFC 8594). */
  sunset?: Date | string
  /** The API reference page's group, nested with `/` (`'Billing/Invoices'`): over the file's `docs.group`. */
  group?: string
  /**
   * Where the operation is in its life, for the API reference page (RFC 0031 §7); default: the file's or its layouts'
   * `docs.status`, else `live`. Deprecation is `deprecated` (with its date) and `sunset`, which send their headers too.
   */
  status?: Exclude<ApiStatus, 'deprecated'>
  /** What replaces it: an operation id, `METHOD /path`, or a URL. */
  successor?: string
  /**
   * The schemes of `api.security` a request needs one of (`['bearer']`); `[]` for none, over `api.defaultSecurity`.
   * Without the credential it answers 401 with `WWW-Authenticate`; verifying it is the app's (a guard or a hook).
   */
  security?: readonly SecurityName[]
  params?: P
  query?: Q
  body?: B
  /** Response schemas by status code (or `default`). */
  responses?: Rs
  /**
   * Run after validation, before the handler, with the typed input (RFC 0019 §6). The `locals` they return are typed
   * on the handler's `ctx.locals`.
   */
  before?: H
  /** Run on the handler's response, last first. */
  after?: readonly After[]
  /**
   * Route rules for this method alone (RFC 0019 §7), and the plugins' keys (RFC 0031): over the endpoint's, its
   * layouts' and the config's. A page's `action` has them too: a POST to the page.
   */
  rules?: Rules
}

type Ok = 200 | 201 | 202 | 203 | 204 | 206
// A library schema can itself expose description or schema. Its validation interface takes precedence.
type ResponseBody<T> = T extends { readonly '~standard': unknown }
  ? InferSource<T>
  : T extends { schema: infer S }
    ? InferSource<S>
    : InferSource<T>

/** The body type of a spec's 2xx response, `undefined` when it names none. */
export type OkBody<Rs> = [keyof Rs & Ok] extends [never]
  ? undefined
  : { [K in keyof Rs & Ok]: ResponseBody<Rs[K]> }[keyof Rs & Ok]

/** Each declared response's body, by status (`{ 200: User; 404: Problem }`). */
export type ResponseTypes<Rs> = {
  [K in keyof Rs]: ResponseBody<Rs[K]>
}

/** What the typed client reads from a `route()` endpoint. Types only. */
export interface RouteTypes<P, Q, B, R, Rs = Record<never, never>> {
  params: In<P>
  query: In<Q>
  body: Body<B>
  /** What a call sends for the three: a field with a default may be missing, and a transform is still to come. */
  input: {
    params: [P] extends [undefined] ? Record<string, never> : InferInput<P>
    query: [Q] extends [undefined] ? Record<string, never> : InferInput<Q>
    body: [B] extends [undefined] ? undefined : InferInput<B>
  }
  /** The 2xx schema of `responses`, else what the handler's `json()` returns. */
  response: R
  /** Every declared response's body, by status. */
  responses: Rs
}

/** A `route()` endpoint with its input and response types (for the typed client). */
export interface TypedRouteHandler<P, Q, B, R, Rs = Record<never, never>> extends RouteHandler {
  readonly '~types'?: RouteTypes<P, Q, B, R, Rs>
  /** Types only: what a page `action` made with it gives the page as `form` (the fields are the body's). */
  readonly '~form'?: FormOutcome<FormInvalid<InferInput<B>>, Response>
}

/** `T` without `problem()`'s answers: the caller gets those as an `ApiError`. */
export type WithoutProblem<T> = T extends unknown ? ('~problem' extends keyof T ? never : T) : never
/** What a handler answers with when it succeeds: an `error()` it may return instead is no data of the client's. */
type Answered<T> = WithoutProblem<Exclude<Awaited<T>, HttpError>>

/**
 * The data of a `json()` response (`TypedResponse<T>`), `unknown` for a plain `Response`, and the data itself when
 * the handler returns data (written by `Accept`, with `codecs` in `src/hooks.ts`).
 */
export type ResponseData<T> =
  Answered<T> extends Response
    ? Answered<T> extends { readonly '~data'?: () => infer D }
      ? D
      : unknown
    : Answered<T>

/** What a schema parses to (keys with a default always set), `{}` without one. */
type In<S> = S extends { readonly '~output': infer O }
  ? O
  : [S] extends [undefined]
    ? Record<string, never>
    : InferSource<S>

/** The body a schema parses to, `undefined` without one. */
type Body<B> = [B] extends [undefined] ? undefined : In<B>

export interface RouteInput<P, Q, B> {
  params: In<P>
  query: In<Q>
  body: Body<B>
}

/** What an endpoint built with `route()` carries for the document generator. */
export interface RouteHandler {
  (ctx: RequestContext): Promise<Response>
  /**
   * The spec, as the OpenAPI document and the schema files read it. The `before` hooks are left out: each takes
   * its route's own typed input, and only the route's handler runs them.
   */
  openapi: Omit<
    RouteSpec<SchemaSource | undefined, SchemaSource | undefined, SchemaSource | undefined>,
    'before'
  >
  /**
   * As a page `action`: the same validation, but invalid input is the form's state (`invalid`), which the page
   * renders with a 400, instead of a problem response. Otherwise what the handler returned (`value`).
   */
  '~submit'(ctx: RequestContext): Promise<FormOutcome<unknown, unknown>>
}

export interface ProblemDetails {
  type?: string
  title?: string
  detail?: string
  instance?: string
  [extension: string]: unknown
}

/** A `problem()` answer. The mark is for types only: beside a `json()` answer, the data's type still counts. */
export interface ProblemResponse extends Response {
  readonly '~problem'?: true
}

/** An RFC 9457 problem response. */
export function problem(status: number, details: ProblemDetails = {}): ProblemResponse {
  const body = {
    type: details.type ?? 'about:blank',
    title: details.title ?? statusTitle(status),
    status,
    ...details,
  }
  return problemJson(body, status)
}

/** The RFC 9457 body, for `responses: { 400: Problem }`. */
export const Problem = s
  .object({
    type: s.string(),
    title: s.string(),
    status: s.integer(),
    detail: s.string().optional(),
    errors: s.array(s.object({ path: s.string(), message: s.string() })).optional(),
  })
  .named('Problem')

/** The 400 every validated route can answer with (same bytes on the Rust runtime). */
export function invalid(issues: Issue[]): Response {
  return problem(400, { detail: 'The request is invalid.', errors: issues })
}

/** A request body as `route()` reads it: its value, whether its fields are text, and what was wrong with it. */
interface ReadBody {
  value: unknown
  strings: boolean
  /** Whether it is long enough to hold very many values. */
  large?: boolean
  error?: Issue
  issue?: string
  /** No codec reads its type (with `codecs` in `src/hooks.ts`): the 415 to answer. */
  unsupported?: Response
}

/** By its characters or bytes; also when nobody says how many there are. */
const isLarge = (length: number | string | null): boolean =>
  !(length !== null && Number(length) <= SCHEMA_LARGE_BODY)

const FORM = /^(?:(multipart\/form-data)|application\/x-www-form-urlencoded)\s*(?:;|$)/i

/** The app's codecs come first (`codecs` in src/hooks.ts), then the types that every app reads. */
function readBody(ctx: RequestContext, schema: Resolved): Promise<ReadBody> {
  const { request } = ctx
  const codecs = codecsOf(ctx)
  return codecs
    ? codecs
        .read(request)
        .then((coded) => (coded ? codedBody(coded, request) : builtIn(request, schema)))
    : builtIn(request, schema)
}

const codedBody = (coded: BodyRead, request: Request): ReadBody =>
  'value' in coded
    ? { value: coded.value, strings: false, large: isLarge(request.headers.get('content-length')) }
    : 'issue' in coded
      ? { value: undefined, strings: false, issue: coded.issue }
      : { value: undefined, strings: false, unsupported: coded.unsupported }

function builtIn(request: Request, schema: Resolved): Promise<ReadBody> {
  const form = FORM.exec(request.headers.get('content-type') ?? '')
  if (!form) return request.text().then(jsonBody)
  return form[1]
    ? multipart(request, uploads(schema.json), schema.json).then((read) => ({
        ...read,
        strings: true,
      }))
    : request.formData().then((fields) => formBody(fields, schema))
}

function jsonBody(text: string): ReadBody {
  if (text === '') return { value: undefined, strings: false }
  try {
    return { value: JSON.parse(text), strings: false, large: isLarge(text.length) }
  } catch {
    return { value: undefined, strings: false, issue: 'Invalid JSON' }
  }
}

function formBody(form: FormData, schema: Resolved): ReadBody {
  const out: Record<string, unknown> = {}
  const plan = fields(schema.json)
  let error: Issue | undefined
  for (const [k, v] of form)
    if (typeof v === 'string' && !formField(out, plan, k, v)) error ??= repeated(k)
  // What was read goes back into the form.
  return { value: out, strings: true, ...(error && { error }) }
}

/** A route module's `search` export, resolved: any schema source (RFC 0021). */
function searchSource(search: unknown): Resolved {
  if (typeof search !== 'object' || search === null)
    throw new TypeError('`search` must be a schema')
  return resolveSchema(search)
}

/** The JSON Schema of a route module's `search` export; `{}` when its library has no JSON Schema form. */
export function searchSchema(search: unknown): Record<string, unknown> {
  return searchSource(search).json ?? {}
}

/**
 * Parses a query string with a route module's `search` schema, into `ctx.search`. Invalid
 * values: with `strict`, a 400 problem response (like `route()`); otherwise the bad keys are
 * dropped and their defaults applied. The Rust runtime does the same (`fyrqo::schema`).
 */
export async function parseSearch(
  search: unknown,
  params: URLSearchParams,
  strict = false,
): Promise<{ value: Record<string, unknown> } | { response: Response }> {
  const source = searchSource(search)
  const raw = queryValues(source.json, params)
  let r = await source.check(raw, '/search', true)
  if (r.issues.length > 0 && !strict) {
    for (const issue of r.issues) {
      const key = issue.path.split('/')[2]
      if (key !== undefined) delete raw[key.replaceAll('~1', '/').replaceAll('~0', '~')]
    }
    r = await source.check(raw, '/search', true)
  }
  if (r.issues.length > 0) return { response: invalid(r.issues) }
  return { value: r.value as Record<string, unknown> }
}

interface Sources {
  params?: Resolved | undefined
  query?: Resolved | undefined
  body?: Resolved | undefined
}

/** A route's validated input, and what was wrong with it. */
interface Read {
  input: { params: unknown; query: unknown; body: unknown }
  issues: Issue[]
  /** The body as it was sent (form fields as text), before validation. */
  raw?: unknown
  /** A body of a type no codec reads: answered 415 before anything else. */
  unsupported?: Response
}

/**
 * Validates params, query and body against a route's schemas, of any source. Synchronous when every check is (the
 * common case, and a request with no body): a promise only for a body or an asynchronous library schema.
 */
function readSources(ctx: RequestContext, sources: Sources): Read | Promise<Read> {
  const read: Read = { input: { params: ctx.params, query: {}, body: undefined }, issues: [] }
  const { params } = sources
  const checked =
    params && whenHere(params.check({ ...ctx.params }, '/params', true), into, read, 'params')
  return whenHere(checked, thenQuery, ctx, sources, read)
}

/** Takes what the check of one source gave. */
function into(checked: Checked, read: Read, key: keyof Read['input']): void {
  read.input[key] = checked.value
  for (const issue of checked.issues) read.issues.push(issue)
}

function thenQuery(_: unknown, ctx: RequestContext, sources: Sources, read: Read): Maybe<Read> {
  const { query } = sources
  const checked =
    query &&
    whenHere(
      query.check(queryValues(query.json, ctx.url.searchParams), '/query', true),
      into,
      read,
      'query',
    )
  return whenHere(checked, thenBody, ctx, sources, read)
}

function thenBody(_: unknown, ctx: RequestContext, { body }: Sources, read: Read): Maybe<Read> {
  return body ? readBody(ctx, body).then((sent) => takeBody(sent, body, read)) : read
}

function takeBody(sent: ReadBody, body: Resolved, read: Read): Maybe<Read> {
  read.raw = sent.value
  if (sent.unsupported) read.unsupported = sent.unsupported
  else if (sent.error) read.issues.push(sent.error)
  else if (sent.issue) read.issues.push({ path: '/body', message: sent.issue })
  else if (sent.value !== undefined) {
    const checked = body.check(sent.value, '/body', sent.strings, sent.large)
    return whenHere(whenHere(checked, into, read, 'body'), () => read)
  } else if (!body.optional()) read.issues.push({ path: '/body', message: 'Required' })
  return read
}

/** Validates params, query and body against a route's JSON Schemas (also used for docs tests). */
export function readInput(
  ctx: RequestContext,
  schemas: {
    params?: Record<string, unknown>
    query?: Record<string, unknown>
    body?: Record<string, unknown>
    bodyOptional?: boolean
  },
): Promise<{ input: { params: unknown; query: unknown; body: unknown }; issues: Issue[] }> {
  const json = (schema: Record<string, unknown> | undefined): Resolved | undefined =>
    schema && resolveSchema(schema)
  const body = json(schemas.body)
  // A promise, as it has always been: callers outside the request path may `.then` it.
  return Promise.resolve(
    readSources(ctx, {
      params: json(schemas.params),
      query: json(schemas.query),
      body: body && { ...body, optional: () => schemas.bodyOptional === true },
    }),
  )
}

/**
 * The JSON Schemas a route validates with (written to `operations.json` for the Rust runtime); `{}` for a source
 * without. `responses`: also its responses' schemas by status, for response validation (`api.validateResponses`).
 */
export function routeSchemas(
  spec: RouteHandler['openapi'],
  responses = false,
): {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: Record<string, unknown>
  bodyOptional?: boolean
  responses?: Record<string, Record<string, unknown>>
} {
  const json = (source: SchemaSource): Record<string, unknown> => resolveSchema(source).json ?? {}
  const checked: Record<string, Record<string, unknown>> = {}
  let any = false
  if (responses)
    for (const [status, entry] of Object.entries(spec.responses ?? {})) {
      if (!entry) continue
      // Every declared status, so `default` covers only the others. Without a JSON Schema (none given, or a library's
      // validation-only schema, which the TS runtime alone checks), `{}`: anything goes.
      const schema = responseSpec(entry).schema
      const resolved = schema && resolveSchema(schema).json
      checked[status] = resolved ?? {}
      any ||= resolved !== undefined
    }
  return {
    ...(spec.params ? { params: json(spec.params) } : {}),
    ...(spec.query ? { query: json(spec.query) } : {}),
    ...(spec.body
      ? { body: json(spec.body), bodyOptional: resolveSchema(spec.body).optional() }
      : {}),
    ...(any ? { responses: checked } : {}),
  }
}

/**
 * What a `route()` handler returns: a `Response`, or (from an async handler) data the server writes by `Accept`,
 * with `codecs` in `src/hooks.ts`. Not `undefined`: a handler that forgets to return is a type error.
 */
type Returned = NonNullable<unknown> | null

/**
 * An endpoint with typed, validated input:
 * `export const GET = route({ params: s.object({ id: s.string() }) }, async (ctx, { params }) => json(…))`
 * `(ctx: RequestContext<'/teams/[id]'>, { body })` types what the layouts' and the file's hooks add to `ctx.locals`.
 */
export function route<
  P extends SchemaSource | undefined = undefined,
  Q extends SchemaSource | undefined = undefined,
  B extends SchemaSource | undefined = undefined,
  Rs extends Responses = Record<never, never>,
  Res extends Returned = Response,
  H extends readonly MethodBefore<P, Q, B>[] = readonly MethodBefore<P, Q, B>[],
  C extends RequestContext = HookRequestContext,
>(
  spec: RouteSpec<P, Q, B, Rs, H>,
  handler: (
    ctx: C & { locals: HookLocals<H[number]> },
    input: RouteInput<P, Q, B>,
  ) => Promise<Res> | (Res & Response),
): TypedRouteHandler<
  P,
  Q,
  B,
  [OkBody<Rs>] extends [undefined] ? ResponseData<Res> : OkBody<Rs>,
  ResponseTypes<Rs>
>
// The handler's `ctx.locals` holds what the method's hooks returned once they have run: typed above, plain here.
export function route<
  P extends SchemaSource | undefined,
  Q extends SchemaSource | undefined,
  B extends SchemaSource | undefined,
  Rs extends Responses,
  Res extends Returned,
  H extends readonly MethodBefore<P, Q, B>[],
>(
  spec: RouteSpec<P, Q, B, Rs, H>,
  handler: (ctx: HookRequestContext, input: RouteInput<P, Q, B>) => Res | Promise<Res>,
): RouteHandler {
  checkLifecycle(spec.deprecated, spec.sunset)
  return validated(spec, handler)
}

/**
 * The handler of `route()` and `implement()`: input validated by the spec, then its `before` hooks, the handler and
 * its `after` hooks. Called as an endpoint, invalid input is a 400 problem; as a page action (`~submit`), it is the
 * form's state.
 */
export function validated<
  P extends SchemaSource | undefined,
  Q extends SchemaSource | undefined,
  B extends SchemaSource | undefined,
>(
  spec: RouteSpec<P, Q, B, Responses>,
  handler: (ctx: HookRequestContext, input: RouteInput<P, Q, B>) => unknown,
): RouteHandler {
  const query = spec.query && resolveSchema(spec.query).json
  if (query && !checkedByLibrary(query)) checkQuery(query)
  if (spec.body) resolveSchema(spec.body)
  if (spec.params) resolveSchema(spec.params)
  // Resolved on the first request, then kept: no schema is rebuilt per request (RFC 0021).
  let sources: Sources | undefined
  const read = (ctx: RequestContext): Read | Promise<Read> => {
    sources ??= {
      params: spec.params && resolveSchema(spec.params),
      query: spec.query && resolveSchema(spec.query),
      body: spec.body && resolveSchema(spec.body),
    }
    return readSources(ctx, sources)
  }
  const run = (ctx: RequestContext, input: Read['input']): Maybe<unknown> => {
    const typed = input as RouteInput<P, Q, B>
    const { before, after } = spec
    const hooked = routed(ctx)
    const handled = (): Maybe<unknown> =>
      given(handler(hooked, typed), (returned) => answerOf(ctx, unlessError(returned)))
    const answer = before
      ? whenHere(
          passBefore(
            before.map((hook) => (c: HookRequestContext) => hook(c, typed)),
            hooked,
          ),
          (early) => (early ? answerOf(ctx, early) : handled()),
        )
      : handled()
    return after
      ? whenHere(answer, (out) => (out instanceof Response ? passAfter(after, hooked, out) : out))
      : answer
  }
  // A promise, as its type says: an app may call its own handlers.
  const fn = (async (ctx: RequestContext) =>
    whenHere(read(ctx), ({ input, issues, unsupported }) => {
      if (unsupported) return unsupported
      return issues.length > 0 ? invalid(issues) : run(ctx, input)
    })) as RouteHandler
  fn.openapi = spec
  fn['~submit'] = async (ctx) => {
    const { input, issues, raw } = await read(ctx)
    return issues.length > 0
      ? { invalid: formState(raw, issues) }
      : { value: await run(ctx, input) }
  }
  return fn
}

/** What a handler gave, as the answer: data rather than a `Response` is written by `Accept` with the app's codecs. */
function answerOf(ctx: RequestContext, out: unknown): Maybe<unknown> {
  if (out instanceof Response) return answerFor(out, ctx.request)
  return codecsOf(ctx)?.respond(out) ?? out
}

/** Fails now on a `deprecated` or `sunset` that isn't a date, and says so when the sunset comes first. */
function checkLifecycle(
  deprecated: boolean | Date | string | undefined,
  sunset: Date | string | undefined,
): void {
  const h = lifecycleHeaders(deprecated, sunset)
  if (h.deprecation && h.sunset && Date.parse(h.sunset) < Number(h.deprecation.slice(1)) * 1000)
    console.warn(
      `[fyrqo] route(): \`sunset\` (${String(sunset)}) is before \`deprecated\` (${String(deprecated)}); RFC 9745 says it must not be`,
    )
}
