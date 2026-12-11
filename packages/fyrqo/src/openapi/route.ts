/**
 * `route(spec, handler)`: an endpoint with a described, validated input. Invalid requests get
 * an RFC 9457 `application/problem+json` 400 before the handler runs. The same spec feeds the
 * OpenAPI document and the typed client.
 */
import type { RequestContext } from '#router'
import { type Infer, type ObjectSchema, type Schema, s } from './schema.ts'
import { type Issue, validate } from './validate.ts'

type AnyObject = ObjectSchema<Record<string, Schema<unknown>>>

export interface ResponseSpec {
  description?: string
  schema?: Schema<unknown>
  /** Default: `application/json` (`application/problem+json` for the `Problem` schema). */
  contentType?: string
}

type Responses = Partial<Record<number | 'default', Schema<unknown> | ResponseSpec>>

export interface RouteSpec<
  P extends AnyObject | undefined = undefined,
  Q extends AnyObject | undefined = undefined,
  B extends Schema<unknown> | undefined = undefined,
  Rs extends Responses = Responses,
> {
  summary?: string
  description?: string
  tags?: string[]
  operationId?: string
  deprecated?: boolean
  /** Security scheme names (from `api.openapi.security`) this operation needs; `[]` for none. */
  security?: string[]
  params?: P
  query?: Q
  body?: B
  /** Response schemas by status code (or `default`). */
  responses?: Rs
}

type Ok = 200 | 201 | 202 | 203 | 204 | 206
/** The body type of a spec's 2xx response, `undefined` when it names none. */
type OkBody<Rs> = [keyof Rs & Ok] extends [never]
  ? undefined
  : {
      [K in keyof Rs & Ok]: Rs[K] extends Schema<infer T>
        ? T
        : Rs[K] extends { schema: Schema<infer T> }
          ? T
          : unknown
    }[keyof Rs & Ok]

/** What the typed client reads from a `route()` endpoint. Types only. */
export interface RouteTypes<P, Q, B, R> {
  params: In<P>
  query: In<Q>
  body: B extends Schema<unknown> ? Infer<B> : undefined
  /** The 2xx schema of `responses`, else what the handler's `json()` returns. */
  response: R
}

/** A `route()` endpoint with its input and response types (for the typed client). */
export interface TypedRouteHandler<P, Q, B, R> extends RouteHandler {
  readonly '~types'?: RouteTypes<P, Q, B, R>
}

/** The data of a `json()` response (`TypedResponse<T>`), `unknown` for a plain `Response`. */
export type ResponseData<T> = Awaited<T> extends { readonly '~data'?: () => infer D } ? D : unknown

/** What a schema parses to (keys with a default always set), `{}` without one. */
type In<S> = S extends { readonly '~output': infer O }
  ? O
  : S extends Schema<unknown>
    ? Infer<S>
    : Record<string, never>

export interface RouteInput<P, Q, B> {
  params: In<P>
  query: In<Q>
  body: B extends Schema<unknown> ? Infer<B> : undefined
}

/** What an endpoint built with `route()` carries for the document generator. */
export interface RouteHandler {
  (ctx: RequestContext): Promise<Response>
  openapi: RouteSpec<AnyObject | undefined, AnyObject | undefined, Schema<unknown> | undefined>
}

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
}

export interface ProblemDetails {
  type?: string
  title?: string
  detail?: string
  instance?: string
  [extension: string]: unknown
}

/** An RFC 9457 problem response. */
export function problem(status: number, details: ProblemDetails = {}): Response {
  const body = {
    type: details.type ?? 'about:blank',
    title: details.title ?? TITLES[status] ?? 'Error',
    status,
    ...details,
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json' },
  })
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

const isForm = (type: string): boolean =>
  type.includes('application/x-www-form-urlencoded') || type.includes('multipart/form-data')

async function readBody(
  request: Request,
): Promise<{ value: unknown; strings: boolean; issue?: string }> {
  const type = request.headers.get('content-type') ?? ''
  if (isForm(type)) {
    const form = await request.formData()
    const out: Record<string, unknown> = {}
    // Own properties, also for a field named `__proto__` (assignment would set the prototype).
    for (const [k, v] of form)
      if (typeof v === 'string')
        Object.defineProperty(out, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        })
    return { value: out, strings: true }
  }
  const text = await request.text()
  if (text === '') return { value: undefined, strings: false }
  try {
    return { value: JSON.parse(text), strings: false }
  } catch {
    return { value: undefined, strings: false, issue: 'Invalid JSON' }
  }
}

const isArrayProp = (schema: Record<string, unknown>): boolean =>
  schema.type === 'array' || (Array.isArray(schema.type) && schema.type.includes('array'))

/** The query values a schema declares: arrays where it wants one, else the first value. */
function rawQuery(
  schema: Record<string, unknown>,
  params: URLSearchParams,
): Record<string, unknown> {
  const raw: Record<string, unknown> = {}
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>
  for (const [k, p] of Object.entries(props)) {
    const all = params.getAll(k)
    if (all.length === 0) continue
    raw[k] = isArrayProp(p) ? all : all[0]
  }
  return raw
}

const searchSchemas = new WeakMap<object, Record<string, unknown>>()

/** The JSON Schema of a route module's `search` export (an `s.object(…)`, or JSON Schema). */
export function searchSchema(search: unknown): Record<string, unknown> {
  if (typeof search !== 'object' || search === null)
    throw new TypeError('`search` must be a schema')
  let json = searchSchemas.get(search)
  if (!json) {
    const s = search as { toJsonSchema?: () => Record<string, unknown> }
    json =
      typeof s.toJsonSchema === 'function' ? s.toJsonSchema() : (search as Record<string, unknown>)
    searchSchemas.set(search, json)
  }
  return json
}

/**
 * Parses a query string with a route module's `search` schema, into `ctx.search`. Invalid
 * values: with `strict`, a 400 problem response (like `route()`); otherwise the bad keys are
 * dropped and their defaults applied. The Rust runtime does the same (`fyrqo::schema`).
 */
export function parseSearch(
  search: unknown,
  params: URLSearchParams,
  strict = false,
): { value: Record<string, unknown> } | { response: Response } {
  const schema = searchSchema(search)
  const raw = rawQuery(schema, params)
  let r = validate(schema, raw, '/search', true)
  if (r.issues.length > 0 && !strict) {
    for (const issue of r.issues) {
      const key = issue.path.split('/')[2]
      if (key !== undefined) delete raw[key.replaceAll('~1', '/').replaceAll('~0', '~')]
    }
    r = validate(schema, raw, '/search', true)
  }
  if (r.issues.length > 0) return { response: invalid(r.issues) }
  return { value: r.value as Record<string, unknown> }
}

/** Validates params, query and body against a route's JSON Schemas (also used for docs tests). */
export async function readInput(
  ctx: RequestContext,
  schemas: {
    params?: Record<string, unknown>
    query?: Record<string, unknown>
    body?: Record<string, unknown>
    bodyOptional?: boolean
  },
): Promise<{ input: { params: unknown; query: unknown; body: unknown }; issues: Issue[] }> {
  const issues: Issue[] = []
  const input = { params: ctx.params as unknown, query: {} as unknown, body: undefined as unknown }
  if (schemas.params) {
    const r = validate(schemas.params, { ...ctx.params }, '/params', true)
    input.params = r.value
    issues.push(...r.issues)
  }
  if (schemas.query) {
    const raw = rawQuery(schemas.query, ctx.url.searchParams)
    const r = validate(schemas.query, raw, '/query', true)
    input.query = r.value
    issues.push(...r.issues)
  }
  if (schemas.body) {
    const b = await readBody(ctx.request)
    if (b.issue) issues.push({ path: '/body', message: b.issue })
    else if (b.value === undefined) {
      if (!schemas.bodyOptional) issues.push({ path: '/body', message: 'Required' })
    } else {
      const r = validate(schemas.body, b.value, '/body', b.strings)
      input.body = r.value
      issues.push(...r.issues)
    }
  }
  return { input, issues }
}

/** The JSON Schemas a route validates with (written to `api.json` for the Rust runtime). */
export function routeSchemas(spec: RouteHandler['openapi']): {
  params?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: Record<string, unknown>
  bodyOptional?: boolean
} {
  return {
    ...(spec.params ? { params: spec.params.toJsonSchema() } : {}),
    ...(spec.query ? { query: spec.query.toJsonSchema() } : {}),
    ...(spec.body ? { body: spec.body.toJsonSchema(), bodyOptional: spec.body.isOptional } : {}),
  }
}

/**
 * An endpoint with typed, validated input:
 * `export const GET = route({ params: s.object({ id: s.string() }) }, async (ctx, { params }) => json(…))`
 */
export function route<
  P extends AnyObject | undefined = undefined,
  Q extends AnyObject | undefined = undefined,
  B extends Schema<unknown> | undefined = undefined,
  Rs extends Responses = Record<never, never>,
  Res extends Response = Response,
>(
  spec: RouteSpec<P, Q, B, Rs>,
  handler: (ctx: RequestContext, input: RouteInput<P, Q, B>) => Res | Promise<Res>,
): TypedRouteHandler<P, Q, B, [OkBody<Rs>] extends [undefined] ? ResponseData<Res> : OkBody<Rs>> {
  let schemas: ReturnType<typeof routeSchemas> | undefined
  const fn = (async (ctx: RequestContext) => {
    schemas ??= routeSchemas(spec as RouteHandler['openapi'])
    const { input, issues } = await readInput(ctx, schemas)
    if (issues.length > 0) return invalid(issues)
    return handler(ctx, input as RouteInput<P, Q, B>)
  }) as RouteHandler
  fn.openapi = spec as unknown as RouteHandler['openapi']
  return fn
}
