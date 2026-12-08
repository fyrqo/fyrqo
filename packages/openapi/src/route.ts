/**
 * `route(spec, handler)`: an endpoint with a described, validated input. Invalid requests get
 * an RFC 9457 `application/problem+json` 400 before the handler runs. The same spec feeds the
 * OpenAPI document and the typed client.
 */
import type { RequestContext } from '@fyrqo/router'
import { type Infer, type ObjectSchema, type Schema, s } from './schema.ts'
import { type Issue, validate } from './validate.ts'

type AnyObject = ObjectSchema<Record<string, Schema<unknown>>>

export interface ResponseSpec {
  description?: string
  schema?: Schema<unknown>
  /** Default: `application/json` (`application/problem+json` for the `Problem` schema). */
  contentType?: string
}

export interface RouteSpec<
  P extends AnyObject | undefined = undefined,
  Q extends AnyObject | undefined = undefined,
  B extends Schema<unknown> | undefined = undefined,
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
  responses?: Partial<Record<number | 'default', Schema<unknown> | ResponseSpec>>
}

type In<S> = S extends Schema<unknown> ? Infer<S> : Record<string, never>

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
    for (const [k, v] of form) if (typeof v === 'string') out[k] = v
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
    const raw: Record<string, unknown> = {}
    const props = (schemas.query.properties ?? {}) as Record<string, Record<string, unknown>>
    for (const [k, p] of Object.entries(props)) {
      const all = ctx.url.searchParams.getAll(k)
      if (all.length === 0) continue
      raw[k] = isArrayProp(p) ? all : all[0]
    }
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
>(
  spec: RouteSpec<P, Q, B>,
  handler: (ctx: RequestContext, input: RouteInput<P, Q, B>) => Response | Promise<Response>,
): RouteHandler {
  let schemas: ReturnType<typeof routeSchemas> | undefined
  const fn = (async (ctx: RequestContext) => {
    schemas ??= routeSchemas(spec as RouteHandler['openapi'])
    const { input, issues } = await readInput(ctx, schemas)
    if (issues.length > 0) return invalid(issues)
    return handler(ctx, input as RouteInput<P, Q, B>)
  }) as RouteHandler
  fn.openapi = spec as RouteHandler['openapi']
  return fn
}
