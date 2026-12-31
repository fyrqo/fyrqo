// Type tests of `fyrqo/openapi`: schemas, routes, contracts and the OpenAPI document (RFC 0019, RFC 0020).
// Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type * as client from 'fyrqo/client'
import {
  ApiError,
  type ApiErrorOf,
  type ApiResult,
  type ArraySchema,
  apiDts,
  type Body,
  type BooleanSchema,
  buildUrl,
  type Client,
  type ClientCall,
  type ClientOptions,
  type ClientVerb,
  type Contract,
  checkResponse,
  contract,
  contractMismatches,
  createClient,
  type EnumSchema,
  type ErrorOf,
  type FromSchema,
  file,
  type HttpMethod,
  type Infer,
  type InferInput,
  type InferSource,
  type Issue,
  implement,
  invalid,
  type JsonSchema,
  type JsonSchemaConverter,
  type JsonSchemaSource,
  type LiteralSchema,
  type NullSchema,
  type NumberSchema,
  type ObjectOutput,
  type ObjectSchema,
  type OPENAPI_VERSION,
  type OpenApiOptions,
  openapiDocument,
  openapiPath,
  operationSchemas,
  type Params,
  type Problem,
  type ProblemDetails,
  type ProblemResponse,
  paginate,
  parseSearch,
  problem,
  type Query,
  type RawSchema,
  type RecordSchema,
  type RequestOf,
  type ResponseData,
  type ResponseOf,
  type ResponseTypes,
  type RouteHandler,
  type RouteInput,
  type RoutePaths,
  type RouteSpec,
  type RouteTypes,
  readInput,
  resolveSchema,
  route,
  routeSchemas,
  type Schema,
  SchemaError,
  type SchemaSource,
  type SecurityScheme,
  type StandardSchemaV1,
  type StringSchema,
  s,
  schemaGaps,
  schemaToTs,
  searchSchema,
  stream,
  type TypedRouteHandler,
  type TypeOnly,
  type,
  type UnionSchema,
  type UnknownSchema,
  useJsonSchemaConverter,
  validate,
} from 'fyrqo/openapi'
import type { RequestContext, RouteDef } from 'fyrqo/router'
import { type HookLocals, type HttpError, json, type TypedResponse } from 'fyrqo/server'

// s: schemas whose type is inferred.
const User = s.object({
  id: s.string(),
  age: s.integer().optional(),
  role: s.enum(['admin', 'user']).default('user'),
})
// What it accepts (a field with a default may be left out) and what it parses to (that field is set).
expectTypeOf<Infer<typeof User>>().toEqualTypeOf<{
  id: string
  age?: number | undefined
  role?: 'admin' | 'user'
}>()
expectTypeOf<ObjectOutput<typeof User.shape>>().toEqualTypeOf<{
  id: string
  role: 'admin' | 'user'
  age?: number | undefined
}>()
expectTypeOf(s.object({ a: s.string() })).toEqualTypeOf<
  ObjectSchema<{ a: ReturnType<typeof s.string> }>
>()
expectTypeOf<StringSchema>().toEqualTypeOf(s.string())
expectTypeOf<NumberSchema>().toEqualTypeOf(s.integer())
expectTypeOf<ArraySchema<string>>().toEqualTypeOf(s.array(s.string()))
expectTypeOf<RecordSchema<string>>().toEqualTypeOf(s.record(s.string()))
expectTypeOf<BooleanSchema>().toEqualTypeOf(s.boolean())
expectTypeOf<NullSchema>().toEqualTypeOf(s.null())
expectTypeOf<UnknownSchema>().toEqualTypeOf(s.unknown())
expectTypeOf<LiteralSchema<'ok'>>().toEqualTypeOf(s.literal('ok'))
expectTypeOf<EnumSchema<'ok'>>().toEqualTypeOf(s.enum(['ok']))
expectTypeOf<UnionSchema<number | string>>().toEqualTypeOf(s.union([s.string(), s.number()]))
expectTypeOf<RawSchema<number>>().toEqualTypeOf(s.json<number>({ type: 'number' }))
expectTypeOf<ObjectSchema<{ a: Schema<string> }>>().toExtend<Schema<{ a: string }>>()
expectTypeOf(s.array(s.number()).parse([])).toEqualTypeOf<number[]>()
expectTypeOf(s.union([s.literal('a'), s.literal(1)]).parse(0)).toEqualTypeOf<'a' | 1>()
expectTypeOf(s.string().nullable().parse('')).toEqualTypeOf<string | null>()
expectTypeOf(s.json<{ x: 1 }>({ type: 'object' }).parse({})).toEqualTypeOf<{ x: 1 }>()
// @ts-expect-error an object schema's shape holds schemas
s.object({ id: 'string' })
// @ts-expect-error an example has the schema's type
s.string().example(1)

// Schema: an abstract class every s.* extends; a Standard Schema too.
// Standard Schema allows explicit undefined on optional fields, including under exactOptionalPropertyTypes.
type External = {
  '~standard': {
    version: 1
    vendor: string
    types?: { input: string; output: number } | undefined
    validate: (
      v: unknown,
    ) => { value: number } | { issues: { message: string; path?: string[] | undefined }[] }
  }
}
expectTypeOf<External>().toExtend<StandardSchemaV1<string, number>>()
expectTypeOf<InferSource<External>>().toEqualTypeOf<number>()
expectTypeOf<InferInput<External>>().toEqualTypeOf<string>()
type Described = External & { description?: string }
expectTypeOf<ResponseTypes<{ 200: Described; 201: { schema: Described } }>>().toEqualTypeOf<{
  200: number
  201: number
}>()

expectTypeOf<Schema<string>>().toExtend<StandardSchemaV1<string>>()
expectTypeOf<Schema<string>['parse']>().toEqualTypeOf<(value: unknown) => string>()
expectTypeOf<Schema<string>['toJsonSchema']>().returns.toEqualTypeOf<JsonSchema>()
expectTypeOf<JsonSchema>().toEqualTypeOf<{ [key: string]: unknown }>()
expectTypeOf(SchemaError).constructorParameters.toEqualTypeOf<[issues: Issue[]]>()
expectTypeOf<SchemaError['issues']>().toEqualTypeOf<Issue[]>()
expectTypeOf<Issue>().toEqualTypeOf<{ path: string; message: string }>()
expectTypeOf<StandardSchemaV1<number>['~standard']['version']>().toEqualTypeOf<1>()

// Schema sources: s.*, any Standard Schema, or a JSON Schema literal; what each infers to.
expectTypeOf<InferSource<typeof User>>().toEqualTypeOf<Infer<typeof User>>()
expectTypeOf<InferSource<TypeOnly<{ n: number }>>>().toEqualTypeOf<{ n: number }>()
expectTypeOf(type<{ n: number }>()).toEqualTypeOf<TypeOnly<{ n: number }>>()
expectTypeOf<TypeOnly<string>>().toHaveProperty('~typeOnly').toEqualTypeOf<true>()
const jsonUser = {
  type: 'object',
  properties: { id: { type: 'string' } },
  required: ['id'],
} as const
expectTypeOf<FromSchema<typeof jsonUser>>().toEqualTypeOf<{ id: string }>()
expectTypeOf<FromSchema<{ readonly enum: readonly ['a', 'b'] }>>().toEqualTypeOf<'a' | 'b'>()
expectTypeOf(jsonUser).toExtend<JsonSchemaSource>()
expectTypeOf<JsonSchemaSource>().toExtend<SchemaSource>()
expectTypeOf<SchemaSource>().toEqualTypeOf<Schema<unknown> | StandardSchemaV1 | JsonSchemaSource>()
expectTypeOf(resolveSchema).parameter(0).toEqualTypeOf<SchemaSource | object>()
expectTypeOf(resolveSchema(User).json).toEqualTypeOf<JsonSchema | undefined>()
expectTypeOf<JsonSchemaConverter>().toEqualTypeOf<(schema: unknown) => JsonSchema | undefined>()
expectTypeOf(useJsonSchemaConverter).parameter(0).toEqualTypeOf<JsonSchemaConverter | undefined>()

// route: typed input from the schemas, and the response type from the handler (or the 2xx schema).
const getUser = route(
  { params: s.object({ id: s.string() }), query: s.object({ full: s.boolean().optional() }) },
  async (_ctx, input) => {
    expectTypeOf(input.params).toEqualTypeOf<{ id: string }>()
    expectTypeOf(input.query).toEqualTypeOf<{ full?: boolean | undefined }>()
    expectTypeOf(input.body).toBeUndefined()
    return json({ id: input.params.id })
  },
)
expectTypeOf(getUser).toExtend<RouteHandler>()
// Answers of two shapes, with and without `async`.
const eitherNow = route({}, (ctx) => (ctx.route.id ? json('open') : json({ done: true })))
const eitherLater = route({}, async (ctx) => (ctx.route.id ? json('open') : json({ done: true })))
expectTypeOf<NonNullable<(typeof eitherNow)['~types']>['response']>().toEqualTypeOf<
  string | { done: boolean }
>()
expectTypeOf(eitherNow).toEqualTypeOf(eitherLater)
// @ts-expect-error data itself comes from an async handler
route({}, () => ({ done: true }))
// A method's own before hooks get the typed input, and what they return types the handler's ctx.locals.
route(
  {
    params: s.object({ id: s.string() }),
    before: [
      (_ctx, input) => {
        expectTypeOf(input.params).toEqualTypeOf<{ id: string }>()
        return { locals: { owner: input.params.id } }
      },
    ],
  },
  async (ctx) => {
    expectTypeOf(ctx.locals.owner).toBeString()
    expectTypeOf(ctx.route.id).toBeString()
    return new Response()
  },
)
// Also behind one that is written elsewhere, whose `locals` the handler has too.
const signed = () => ({ locals: { by: 'ada' } })
route(
  {
    params: s.object({ id: s.integer() }),
    before: [
      signed,
      (_ctx, { params }) => {
        expectTypeOf(params).toEqualTypeOf<{ id: number }>()
        return { locals: { next: params.id + 1 } }
      },
    ],
  },
  async ({ locals }) => {
    expectTypeOf(locals.by).toBeString()
    expectTypeOf(locals.next).toBeNumber()
    return new Response()
  },
)
// @ts-expect-error a before hook answers with a Response, not a string
route({ before: [() => 'no'] }, async () => new Response())
expectTypeOf<TypedRouteHandler<undefined, undefined, undefined, string>>().toExtend<RouteHandler>()
expectTypeOf(route({ responses: { 200: User } }, async () => new Response())).toExtend<
  TypedRouteHandler<undefined, undefined, undefined, Infer<typeof User>>
>()
expectTypeOf<NonNullable<(typeof getUser)['~types']>['response']>().toEqualTypeOf<{ id: string }>()
declare const ctx: RequestContext
expectTypeOf<RouteHandler>().toBeCallableWith(ctx)
expectTypeOf<RouteHandler['openapi']>().toHaveProperty('summary')
expectTypeOf<RouteSpec>().toHaveProperty('responses')
// The reference page's group and lifecycle (RFC 0031 §7).
expectTypeOf<RouteSpec['group']>().toEqualTypeOf<string | undefined>()
// `deprecated` is `route({ deprecated, sunset })`, which sends the headers too.
expectTypeOf<RouteSpec['status']>().toEqualTypeOf<
  'live' | 'beta' | 'experimental' | 'retired' | undefined
>()
expectTypeOf<RouteSpec['successor']>().toEqualTypeOf<string | undefined>()
// @ts-expect-error a status is one of the four
route({ status: 'gone' }, async () => new Response())
// @ts-expect-error deprecation is `deprecated`, with its date
route({ status: 'deprecated' }, async () => new Response())
// A body as the handler gets it: a field with a default is always set, as in `params` and `query`.
expectTypeOf<RouteInput<undefined, undefined, typeof User>['body']>().toEqualTypeOf<
  ObjectOutput<typeof User.shape>
>()
expectTypeOf<RouteTypes<undefined, undefined, undefined, string>['response']>().toBeString()
expectTypeOf<ResponseData<Promise<ReturnType<typeof json<{ a: 1 }>>>>>().toEqualTypeOf<{ a: 1 }>()
// An error the handler may return is no data of the client's.
expectTypeOf<ResponseData<Promise<TypedResponse<{ a: 1 }> | HttpError>>>().toEqualTypeOf<{ a: 1 }>()
expectTypeOf<ResponseData<Promise<{ a: 1 } | HttpError>>>().toEqualTypeOf<{ a: 1 }>()
expectTypeOf<ResponseTypes<{ 200: typeof User; 404: typeof Problem }>>().toEqualTypeOf<{
  200: Infer<typeof User>
  404: Infer<typeof Problem>
}>()
// @ts-expect-error a body schema is a schema source
route({ body: 42 }, async () => new Response())

// contract and implement: one declaration both sides type-check against.
const getPost = contract({
  method: 'GET',
  path: '/api/posts/{id}',
  params: s.object({ id: s.string() }),
  responses: { 200: s.object({ title: s.string() }) },
})
expectTypeOf(contract({ method: 'POST', path: '/x' }).method).toEqualTypeOf<'POST'>()
expectTypeOf(getPost.method).toEqualTypeOf<'GET'>()
expectTypeOf(getPost.path).toEqualTypeOf<'/api/posts/{id}'>()
expectTypeOf<Contract['method']>().toEqualTypeOf<HttpMethod>()
expectTypeOf<Contract<'GET', '/x'>['path']>().toEqualTypeOf<'/x'>()
expectTypeOf(implement(getPost, async () => json({ title: 'x' })).contract).toEqualTypeOf(getPost)
// @ts-expect-error the 2xx body is the contract's
implement(getPost, async () => json({ title: 1 }))
// @ts-expect-error beside a problem too
implement(getPost, async (_ctx, { params }) => (params.id ? json({ title: 1 }) : problem(404)))
// `ctx` can be typed as the endpoint's own, as in a plain handler: `RequestContext<'/api/posts/[id]'>`.
type OwnContext = RequestContext<{ id: string }> & { locals: { user: { id: string } } }
implement(getPost, async (ctx: OwnContext) => json({ title: ctx.locals.user.id }))
route({ body: User }, async (ctx: OwnContext, { body }) => json({ by: ctx.locals.user.id, body }))
const stamp = () => ({ locals: { at: 1 } })
route({ before: [stamp] }, async (ctx: OwnContext & { locals: HookLocals<typeof stamp> }) =>
  json({ by: ctx.locals.user.id, at: ctx.locals.at.toFixed() }),
)
// @ts-expect-error a contract has a method
contract({ path: '/x' })

// Errors as problem details.
expectTypeOf(problem(404)).toEqualTypeOf<ProblemResponse>()
expectTypeOf<ProblemResponse>().toExtend<Response>()
// The parts of a client, as `fyrqo/client` has them.
expectTypeOf<ClientCall>().toEqualTypeOf<client.ClientCall>()
expectTypeOf<ClientVerb<{ '/x': { get: { response: string } } }, 'get'>>().toEqualTypeOf<
  client.ClientVerb<{ '/x': { get: { response: string } } }, 'get'>
>()
expectTypeOf(problem).toExtend<(status: number, details?: ProblemDetails) => Response>()
expectTypeOf<
  ResponseData<Promise<TypedResponse<{ a: 1 }> | ReturnType<typeof problem>>>
>().toEqualTypeOf<{ a: 1 }>()
expectTypeOf(invalid).toEqualTypeOf<(issues: Issue[]) => Response>()
expectTypeOf<Infer<typeof Problem>>().toExtend<{ type: string; title: string; status: number }>()
expectTypeOf<ProblemDetails['title']>().toEqualTypeOf<string | undefined>()

// Validation helpers the generated server uses.
expectTypeOf(validate).returns.toEqualTypeOf<{ value: unknown; issues: Issue[] }>()
expectTypeOf(parseSearch).returns.toEqualTypeOf<
  Promise<{ value: Record<string, unknown> } | { response: Response }>
>()
expectTypeOf(searchSchema).toEqualTypeOf<(search: unknown) => Record<string, unknown>>()
expectTypeOf(readInput).parameter(0).toEqualTypeOf<RequestContext>()
expectTypeOf(routeSchemas).parameter(0).toEqualTypeOf<RouteHandler['openapi']>()
expectTypeOf(checkResponse).toEqualTypeOf<
  (handler: unknown, operation: string, response: Response) => Promise<Response>
>()

// The document and its generated types.
expectTypeOf(
  openapiDocument([contract({ method: 'GET', path: '/items', responses: { 200: s.string() } })], {
    info: { title: 'items', version: '1' },
  }),
).toEqualTypeOf<Record<string, unknown>>()
expectTypeOf<typeof OPENAPI_VERSION>().toEqualTypeOf<'3.2.1'>()
expectTypeOf(openapiPath).toEqualTypeOf<(pattern: string) => string>()
expectTypeOf(openapiDocument).toExtend<
  (routes: RouteDef[], options: OpenApiOptions) => Record<string, unknown>
>()
// Each operation's route rules (RFC 0019 §7): its rate limit and `Cache-Control` go into the document.
expectTypeOf<Parameters<typeof openapiDocument>[2]>().toExtend<
  ((route: RouteDef, method: string) => { cache?: string }) | undefined
>()
expectTypeOf<OpenApiOptions['info']>().toExtend<{ title: string; version: string }>()
expectTypeOf<SecurityScheme['type']>().toEqualTypeOf<
  'http' | 'apiKey' | 'oauth2' | 'openIdConnect' | 'mutualTLS'
>()
// Each entry: a route's schemas, and what the Rust runtime enforces of the rest of its spec.
expectTypeOf(operationSchemas).returns.toEqualTypeOf<
  Record<
    string,
    ReturnType<typeof routeSchemas> & { security?: string[]; deprecation?: string; sunset?: string }
  >
>()
expectTypeOf(schemaGaps).toEqualTypeOf<(routes: RouteDef[]) => string[]>()
expectTypeOf(contractMismatches).toEqualTypeOf<(routes: RouteDef[]) => string[]>()
expectTypeOf(schemaToTs).returns.toBeString()
expectTypeOf(apiDts).parameter(1).toEqualTypeOf<string | undefined>()

// The client and its helper types, as `fyrqo/client` has them.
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
}
expectTypeOf(createClient<Paths>()).toEqualTypeOf<Client<Paths>>()
expectTypeOf<Client<Paths>['call']>().toBeFunction()
expectTypeOf(createClient<Paths>({ baseUrl: '', timeout: 1000 })).toEqualTypeOf<Client<Paths>>()
expectTypeOf<ClientOptions['baseUrl']>().toEqualTypeOf<string | undefined>()
// @ts-expect-error an unknown option is a typo
createClient<Paths>({ base: '' })
expectTypeOf(createClient<Paths>().get('/api/a/{id}', { params: { id: '1' } })).toEqualTypeOf<
  Promise<{ ok: true }>
>()
// @ts-expect-error the path's params are required
createClient<Paths>().get('/api/a/{id}')
expectTypeOf(buildUrl).returns.toBeString()
expectTypeOf<HttpMethod>().toEqualTypeOf<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>()
expectTypeOf<keyof RoutePaths>().toBeNever()
expectTypeOf<Params<typeof getPost>>().toEqualTypeOf<{ id: string }>()
expectTypeOf<Query<typeof getPost>>().toEqualTypeOf<Record<string, never>>()
expectTypeOf<Body<typeof getPost>>().toBeUndefined()
expectTypeOf<ResponseOf<typeof getPost>>().toEqualTypeOf<{ title: string }>()
expectTypeOf<RequestOf<typeof getPost>['params']>().toEqualTypeOf<{ id: string }>()
expectTypeOf<ErrorOf<typeof getPost>>().toBeNever()
expectTypeOf<ApiResult<typeof getPost>>().toExtend<{ ok: boolean; response: Response }>()
expectTypeOf<ApiErrorOf<typeof getPost>>().toExtend<ApiError>()
expectTypeOf(ApiError).constructorParameters.toEqualTypeOf<
  [status: number, problem: unknown, response: Response]
>()

expectTypeOf(file(new Blob(), { range: true })).toEqualTypeOf<Response>()
expectTypeOf(paginate({ items: [42], cursor: null, limit: 1 })).toExtend<Response>()
expectTypeOf(stream([{ id: 1 }])).toExtend<Response>()
expectTypeOf(s.file().parse(new File([], 'note'))).toEqualTypeOf<File>()
expectTypeOf<Infer<ReturnType<typeof s.page<number>>>>().toEqualTypeOf<{
  items: number[]
  next: string | null
}>()
expectTypeOf<Infer<ReturnType<typeof s.stream<string>>>>().toEqualTypeOf<AsyncIterable<string>>()
