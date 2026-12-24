/**
 * The OpenAPI 3.2 document for a package of contracts or an app's `route()` endpoints (endpoints without
 * one are listed with what the path tells), and the webhooks it sends (`api.webhooks`). Both runtimes serve this
 * exact document.
 */

import { lifecycleHeaders } from '#config/api'
import { RATE_LIMIT_KEY } from '#config/defaults'
import { isRecord } from '#config/guards'
import { STATUS_TITLES } from '#config/http'
import type { RouteDef } from '#router'
import type { RouteRules } from '#spec'
import { componentSchemas, names } from './components.ts'
import type { Contract } from './contract.ts'
import { DocsCollector, type DocumentRoute } from './docs-meta.ts'
import { described, fields } from './fields.ts'
import { openapiPath, PARAM } from './path.ts'
import { Problem, type RouteHandler, responseSpec, routeSchemas, searchSchema } from './route.ts'
import type { JsonSchema, Schema } from './schema.ts'
import { resolveSchema, type SchemaSource } from './source.ts'
import { uploads } from './upload.ts'

type DocumentContract = Omit<Contract, 'before' | 'after' | '~types'>

/** Document a contract without manufacturing a request handler or executing app code. */
function documentRoute(item: RouteDef | DocumentContract): {
  r: DocumentRoute
  c?: DocumentContract
  def?: RouteDef
} {
  if ('pattern' in item) return { r: item, def: item }
  if (!item.path.startsWith('/') || !METHODS.some((method) => method === item.method))
    throw new Error('A contract needs an HTTP method and a path starting with /.')
  const pattern = item.path.replace(/\{([^{}]+)\}/g, '[$1]')
  return { r: { pattern, id: pattern.slice(1), layouts: [] }, c: item }
}

/** An `s.*` schema (from any copy of this package: the routes may come from a server bundle). */
const isFyrqoSchema = (v: unknown): v is Schema<unknown> =>
  typeof (v as { toJsonSchema?: unknown } | null)?.toJsonSchema === 'function'

/**
 * A page's `action` made with `implement()` or `route()`: it carries its spec, validated as `ACTION <pattern>` on
 * both runtimes (RFC 0019, RFC 0021). Page actions answer with HTML, so they are not in the document.
 */
const actionSpec = (r: RouteDef): RouteHandler['openapi'] | undefined => {
  const fn: unknown = r.page?.action
  return isValidated(fn) ? fn.openapi : undefined
}
const isValidated = (fn: unknown): fn is RouteHandler =>
  typeof fn === 'function' &&
  typeof Reflect.get(fn, 'openapi') === 'object' &&
  typeof Reflect.get(fn, '~submit') === 'function'

/** The OpenAPI version of the document `fyrqo/openapi` writes. */
export const OPENAPI_VERSION = '3.2.1'

export interface SecurityScheme {
  type: 'http' | 'apiKey' | 'oauth2' | 'openIdConnect' | 'mutualTLS'
  scheme?: string
  bearerFormat?: string
  name?: string
  in?: 'query' | 'header' | 'cookie'
  description?: string
  [key: string]: unknown
}

export interface OpenApiOptions {
  info: {
    title: string
    version: string
    summary?: string
    description?: string
    contact?: { name?: string; url?: string; email?: string }
    license?: { name: string; identifier?: string; url?: string }
  }
  servers?: { url: string; description?: string }[]
  /** `components.securitySchemes`; operations name them in `security`. */
  security?: Record<string, SecurityScheme>
  /** The document's `security`: the schemes of every operation that names none (`api.defaultSecurity`). */
  defaultSecurity?: readonly string[]
  /** Path globs (`/api/*`) or tag names to include; default: every endpoint. */
  include?: string[]
  /** Path globs or tag names to leave out. */
  exclude?: string[]
  /** Outgoing webhooks by event name (`order.paid`): the document's `webhooks` (`api.webhooks`). */
  webhooks?: Record<string, WebhookSpec>
  /**
   * `api.version`, for the reference page: the header that picks a version, where the versions are (the full path,
   * `/api/v{version}`), and the version of a request without the header. The document's `x-fyrqo-version`.
   */
  version?: { header: string; path: string; default?: string }
}

/** An outgoing webhook event (`api.webhooks`): what the app sends, signed with `sign()` (Standard Webhooks). */
export interface WebhookSpec {
  /** The JSON body's schema: `s.*`, JSON Schema, or another library's (RFC 0021). */
  payload: SchemaSource
  summary?: string
  description?: string
  tags?: string[]
  /** Default: the event name in camel case (`order.paid` → `orderPaid`). */
  operationId?: string
  deprecated?: boolean
}

/** The Standard Webhooks headers every delivery carries, as the document lists them. */
const WEBHOOK_HEADERS = [
  [
    'webhook-id',
    "The delivery's id: the same for each retry of a message, the key to process it once.",
  ],
  ['webhook-timestamp', 'When it was signed, in Unix seconds.'],
  [
    'webhook-signature',
    '`v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`; several are space-separated.',
  ],
].map(([name, description]) => ({
  name,
  in: 'header',
  required: true,
  description,
  schema: { type: 'string' },
}))

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

const pathParams = (pattern: string): string[] =>
  [...pattern.matchAll(PARAM)].map((m) => m[1] as string)

const glob = (g: string): RegExp =>
  new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)

function selected(path: string, tags: string[], options: OpenApiOptions): boolean {
  const hit = (rules: string[]): boolean =>
    rules.some((r) => (r.startsWith('/') ? glob(r).test(path) : tags.includes(r)))
  if (options.include && options.include.length > 0 && !hit(options.include)) return false
  return !(options.exclude && hit(options.exclude))
}

const camel = (path: string): string =>
  path
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join('')

/** What the document shows of an operation's route rules: its rate limit and its `Cache-Control`. */
type OperationRules = Pick<RouteRules, 'cache' | 'rateLimit'>

/**
 * What an operation's route rules say to its callers (RFC 0019 §7): its rate limit (`x-rate-limit`, and the 429 with
 * the `RateLimit` headers) and its `Cache-Control`, on the success answers.
 */
function describeRules(
  op: Record<string, unknown>,
  responses: Record<string, unknown>,
  rules: OperationRules | undefined,
): void {
  const limit = rules?.rateLimit?.rule
  if (limit) {
    const header = (description: string) => ({ description, schema: { type: 'string' } })
    responses['429'] ??= {
      description: STATUS_TITLES[429] ?? 'Too Many Requests',
      headers: {
        RateLimit: header('What is left of the limit, and when it resets.'),
        'RateLimit-Policy': header('The limit: requests (`q`) per window of seconds (`w`).'),
        'Retry-After': header('Seconds until a request may be made again.'),
      },
    }
  }
  const cache = rules?.cache
  if (cache)
    for (const [code, response] of Object.entries(responses))
      if (
        (code.startsWith('2') || code === 'default') &&
        response &&
        typeof response === 'object'
      ) {
        const headers: unknown = Reflect.get(response, 'headers')
        Reflect.set(response, 'headers', {
          ...(headers && typeof headers === 'object' ? headers : {}),
          'Cache-Control': { schema: { type: 'string' }, example: cache },
        })
      }
  if (limit)
    op['x-rate-limit'] = {
      limit: limit.limit,
      window: limit.window,
      key: limit.key ?? RATE_LIMIT_KEY,
    }
}

/** An operation's parameters: its path's, typed by `params`, then each field of `query`. */
function parametersOf(
  pattern: string,
  spec: RouteHandler['openapi'],
  of: (source: SchemaSource) => JsonSchema,
  document: JsonSchema,
  search: JsonSchema | undefined,
): Record<string, unknown>[] {
  const parameters: Record<string, unknown>[] = []
  const params = fields(spec.params ? of(spec.params) : undefined, document)
  for (const name of pathParams(pattern))
    parameters.push({
      name,
      in: 'path',
      required: true,
      schema: params.props.has(name) ? described(params, name) : { type: 'string' },
    })
  const seen = new Set<string>()
  for (const q of [spec.query ? of(spec.query) : undefined, search]) {
    if (!q) continue
    const plan = fields(q, document)
    for (const name of plan.props.keys()) {
      if (seen.has(name)) continue
      seen.add(name)
      const { description, ...rest } = described(plan, name)
      parameters.push({
        name,
        in: 'query',
        ...(description ? { description } : {}),
        required: plan.required.has(name),
        schema: rest,
        ...(rest.type === 'array' ? { explode: true } : {}),
      })
    }
  }
  return parameters
}

/** Media types and failures for one route or published contract. */
function responseContent(
  spec: RouteHandler['openapi'],
  of: (source: SchemaSource) => JsonSchema,
  content: (s: JsonSchema) => Record<string, { schema: JsonSchema }>,
): Record<string, unknown> {
  const responses: Record<string, unknown> = {}
  for (const [code, value] of Object.entries(spec.responses ?? {})) {
    // Duck-typed: the routes may come from another copy of this package (a server bundle).
    if (value === undefined) continue
    const r = responseSpec(value)
    const problemBody = isFyrqoSchema(r.schema) && r.schema.componentName === Problem.componentName
    const stream = r.schema && resolveSchema(r.schema).json?.['x-fyrqo-stream']
    const type =
      r.contentType ??
      (stream ? 'text/event-stream' : problemBody ? 'application/problem+json' : 'application/json')
    // Data a handler returns is written by `Accept`: in JSON or a codec's type.
    const media = (schema: JsonSchema) =>
      type === 'application/json'
        ? content(schema)
        : type === 'text/event-stream' && stream
          ? {
              [type]: {
                itemSchema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'string',
                      contentMediaType: 'application/json',
                      contentSchema: schema['x-fyrqo-stream'] ?? stream,
                    },
                  },
                },
              },
            }
          : { [type]: { schema } }
    responses[code] = {
      description: r.description ?? STATUS_TITLES[Number(code)] ?? 'Response',
      ...(r.schema ? { content: media(of(r.schema)) } : {}),
    }
  }
  const validates = spec.params || spec.query || spec.body
  if (validates && !responses['400'])
    responses['400'] = {
      description: 'The request is invalid.',
      content: { 'application/problem+json': { schema: of(Problem) } },
    }
  if (Object.keys(responses).length === 0) responses.default = { description: 'Response' }
  return responses
}

/**
 * The OpenAPI 3.2 document for `routes`. `rules`: each operation's route rules, for its rate limit and its
 * `Cache-Control`. `codecTypes`: the media types of the app's body codecs (`codecs` in `src/hooks.ts`, RFC 0031 §6),
 * listed beside JSON for every request body and every JSON response, with the same schema.
 */
export function openapiDocument(
  routes: readonly (RouteDef | DocumentContract)[],
  options: OpenApiOptions,
  rules?: (route: RouteDef, method: string) => OperationRules,
  codecTypes: readonly string[] = [],
): Record<string, unknown> {
  /** JSON, then each codec's type, all with `schema`: what a body of this schema may be sent or answered as. */
  const content = (schema: JsonSchema): Record<string, { schema: JsonSchema }> => {
    const out: Record<string, { schema: JsonSchema }> = { 'application/json': { schema } }
    for (const type of codecTypes) out[type] ??= { schema }
    return out
  }
  const { components, named, local } = componentSchemas()
  const document = { components: { schemas: components } }
  const unique = names()
  const emit = (schema: Schema<unknown>): JsonSchema => {
    const json = schema.toJsonSchema(emit)
    return schema.componentName ? named(schema.componentName, json) : json
  }
  /** Any source: `s.*` with its named schemas hoisted; another's JSON Schema; `{}` for one without (RFC 0021). */
  const of = (source: SchemaSource): JsonSchema =>
    isFyrqoSchema(source) ? emit(source) : local(resolveSchema(source).json ?? {})
  const tags: string[] = []
  const paths: Record<string, Record<string, unknown>> = {}
  const docs = new DocsCollector()
  const sorted = routes
    .map(documentRoute)
    .filter(({ r, c }) => r.endpoint || c)
    .sort((a, b) => (a.r.pattern < b.r.pattern ? -1 : a.r.pattern === b.r.pattern ? 0 : 1))
  // OpenAPI has no variable-length path segment. Prefer the single-segment route on a collision.
  const shape = (pattern: string) => openapiPath(pattern).replace(/\{[^{}]+\}/g, '{}')
  const plain = new Set(
    sorted.filter(({ r }) => !r.pattern.includes('[...')).map(({ r }) => shape(r.pattern)),
  )
  for (const { r, c, def } of sorted) {
    const catchall = r.pattern.includes('[...')
    if (catchall && plain.has(shape(r.pattern))) continue
    const search = def?.page?.search ?? def?.endpoint?.search
    const query = search === undefined ? undefined : local(searchSchema(search))
    const path = openapiPath(r.pattern)
    for (const method of METHODS) {
      const fn = r.endpoint?.[method] as Partial<RouteHandler> | undefined
      if (c ? method !== c.method : !fn) continue
      const spec: RouteHandler['openapi'] = c ?? fn?.openapi ?? {}
      const opTags = spec.tags ?? []
      if (!selected(r.pattern, opTags, options) && !selected(path, opTags, options)) continue
      for (const t of opTags) if (!tags.includes(t)) tags.push(t)
      const op: Record<string, unknown> = {}
      if (opTags.length > 0) op.tags = opTags
      if (spec.summary) op.summary = spec.summary
      if (spec.description) op.description = spec.description
      op.operationId = unique(spec.operationId ?? `${method.toLowerCase()}${camel(path)}`)
      if (catchall) op['x-fyrqo-catch-all'] = true
      Object.assign(op, docs.operation(r, spec))
      const parameters = parametersOf(r.pattern, spec, of, document, query)
      if (parameters.length > 0) op.parameters = parameters
      if (spec.body)
        op.requestBody = {
          required: !resolveSchema(spec.body).optional(),
          content: uploads(resolveSchema(spec.body).json)
            ? { 'multipart/form-data': { schema: of(spec.body) } }
            : content(of(spec.body)),
        }
      const responses = responseContent(spec, of, content)
      describeRules(op, responses, def && rules?.(def, method))
      op.responses = responses
      if (spec.security) op.security = requirements(spec.security)
      const group = paths[path] ?? {}
      paths[path] = group
      const verb = method.toLowerCase()
      if (Object.hasOwn(group, verb)) throw new Error(`Duplicate operation: ${method} ${path}`)
      group[verb] = op
    }
  }
  const doc: Record<string, unknown> = { openapi: OPENAPI_VERSION, info: options.info }
  if (options.servers && options.servers.length > 0) doc.servers = options.servers
  if (tags.length > 0) doc.tags = tags.map((name) => ({ name }))
  if (options.defaultSecurity) doc.security = requirements(options.defaultSecurity)
  if (options.version) doc['x-fyrqo-version'] = { ...options.version }
  const groups = docs.described()
  if (groups.length > 0) doc['x-fyrqo-groups'] = groups
  doc.paths = paths
  if (options.webhooks && Object.keys(options.webhooks).length > 0)
    doc.webhooks = webhookItems(options.webhooks, of, unique)
  const comp: Record<string, unknown> = {}
  if (Object.keys(components).length > 0)
    comp.schemas = Object.fromEntries(
      Object.entries(components).sort(([a], [b]) => (a < b ? -1 : 1)),
    )
  if (options.security && Object.keys(options.security).length > 0)
    comp.securitySchemes = options.security
  if (Object.keys(comp).length > 0) doc.components = comp
  return doc
}

/** Security requirements: any one of the schemes (`[{ bearer: [] }, { apiKey: [] }]`); `[]` for none. */
const requirements = (names: readonly string[]): Record<string, string[]>[] =>
  names.map((name) => ({ [name]: [] }))

/** `webhooks`: one `post` per event, its body the payload's schema, in name order. */
function webhookItems(
  webhooks: Record<string, WebhookSpec>,
  of: (source: SchemaSource) => JsonSchema,
  unique: (name: string) => string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const name of Object.keys(webhooks).sort()) {
    const w = webhooks[name]
    if (!w) continue
    const id = camel(name)
    const post: Record<string, unknown> = {}
    if (w.tags && w.tags.length > 0) post.tags = w.tags
    if (w.summary) post.summary = w.summary
    if (w.description) post.description = w.description
    post.operationId = unique(w.operationId ?? id.charAt(0).toLowerCase() + id.slice(1))
    if (w.deprecated) post.deprecated = true
    post.parameters = WEBHOOK_HEADERS
    post.requestBody = {
      required: true,
      content: { 'application/json': { schema: of(w.payload) } },
    }
    post.responses = { '2XX': { description: 'Received.' } }
    out[name] = { post }
  }
  return out
}

/** What `operations.json` holds of one `route()`: its schemas, `security`, and its `Deprecation` and `Sunset`. */
export type OperationEntry = ReturnType<typeof routeSchemas> & {
  security?: string[]
  deprecation?: string
  sunset?: string
}

/**
 * Validation schemas per operation (`"GET /api/users/[id]"`), with what the Rust runtime enforces of the rest of the
 * spec (`security`, `deprecated`, `sunset`). `responses`: with the response schemas, when responses are checked
 * (`api.validateResponses`).
 */
export function operationSchemas(
  routes: RouteDef[],
  responses = false,
): Record<string, OperationEntry> {
  const out: Record<string, OperationEntry> = {}
  for (const r of routes) {
    for (const method of METHODS) {
      const spec = (r.endpoint?.[method] as Partial<RouteHandler> | undefined)?.openapi
      if (!spec) continue
      out[`${method} ${r.pattern}`] = {
        ...routeSchemas(spec, responses),
        ...(spec.security ? { security: [...spec.security] } : {}),
        ...lifecycleHeaders(spec.deprecated, spec.sunset),
      }
    }
    const action = actionSpec(r)
    if (action) out[`ACTION ${r.pattern}`] = routeSchemas(action)
    // A route's `search` schema (the page's, else the endpoint's): `ctx.search` on both runtimes.
    const search = r.page?.search ?? r.endpoint?.search
    if (search !== undefined) out[`SEARCH ${r.pattern}`] = { query: searchSchema(search) }
  }
  return out
}

/**
 * The inputs whose schema has no JSON Schema form (`"POST /x body"`): a library's validation-only rule or
 * `type<T>()`. The Rust runtime can't validate them, so a portable build fails on them (`portable: false` keeps
 * them, validated by their library on the TS runtime); the document shows them as `{}`.
 */
export function schemaGaps(routes: RouteDef[]): string[] {
  const out: string[] = []
  const gap = (source: unknown): boolean =>
    typeof source === 'object' && source !== null && resolveSchema(source).json === undefined
  const parts = ['params', 'query', 'body'] as const
  for (const r of routes) {
    for (const method of METHODS) {
      const spec = (r.endpoint?.[method] as Partial<RouteHandler> | undefined)?.openapi
      if (!spec) continue
      for (const part of parts) if (gap(spec[part])) out.push(`${method} ${r.pattern} ${part}`)
    }
    const action = actionSpec(r)
    if (action)
      for (const part of parts) if (gap(action[part])) out.push(`ACTION ${r.pattern} ${part}`)
    const search = r.page?.search ?? r.endpoint?.search
    if (gap(search)) out.push(`SEARCH ${r.pattern}`)
  }
  return out
}

/**
 * Endpoints whose `implement(contract, …)` names another method or path than their route's
 * (`"GET /api/users/[id]: the contract says POST /api/user/{id}"`), and page actions whose contract is not a `POST`
 * to their page (`"ACTION /signup: …"`): a build error.
 */
export function contractMismatches(routes: RouteDef[]): string[] {
  const out: string[] = []
  const check = (fn: unknown, method: string, at: string, pattern: string): void => {
    const c: unknown = typeof fn === 'function' ? Reflect.get(fn, 'contract') : undefined
    if (typeof c !== 'object' || c === null) return
    const m = Reflect.get(c, 'method')
    const p = Reflect.get(c, 'path')
    if (typeof m !== 'string' || typeof p !== 'string') return
    if (m !== method || openapiPath(p) !== openapiPath(pattern))
      out.push(`${at} ${pattern}: the contract says ${m} ${p}`)
  }
  for (const r of routes) {
    for (const method of METHODS) check(r.endpoint?.[method], method, method, r.pattern)
    // Forms post: a page action's contract is a `POST` to the page.
    check(r.page?.action, 'POST', 'ACTION', r.pattern)
  }
  return out
}

/**
 * Endpoints whose `route({ security })` names a scheme `schemes` lacks (`"GET /api/me: oauth"`): a build error, as
 * no request could pass them.
 */
export function undeclaredSchemes(routes: RouteDef[], schemes: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const r of routes)
    for (const method of METHODS) {
      const fn: unknown = r.endpoint?.[method]
      const spec: unknown = typeof fn === 'function' ? Reflect.get(fn, 'openapi') : undefined
      const security: unknown = isRecord(spec) ? spec.security : undefined
      for (const name of Array.isArray(security) ? security : [])
        if (typeof name === 'string' && !Object.hasOwn(schemes, name))
          out.push(`${method} ${r.pattern}: ${name}`)
    }
  return out
}
