import { expect, test } from 'bun:test'
import type { RequestContext, RouteDef } from '#router'
import {
  apiDts,
  buildUrl,
  createClient,
  openapiDocument,
  openapiPath,
  operationSchemas,
  Problem,
  route,
  s,
  validate,
} from '../../src/openapi/index.ts'

const User = s
  .object({
    id: s.string().uuid(),
    email: s.string().email(),
    name: s.string().min(1).max(40).optional(),
    roles: s.array(s.enum(['admin', 'user'])).default(['user']),
  })
  .named('User')

test('s.* emits JSON Schema 2020-12', () => {
  expect(User.toJsonSchema()).toEqual({
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      email: { type: 'string', format: 'email' },
      name: { type: 'string', minLength: 1, maxLength: 40 },
      roles: {
        type: 'array',
        items: { type: 'string', enum: ['admin', 'user'] },
        default: ['user'],
      },
    },
    required: ['id', 'email'],
  })
  expect(s.integer().min(1).nullable().toJsonSchema()).toEqual({
    type: ['integer', 'null'],
    minimum: 1,
  })
  expect(s.union([s.string(), s.number()]).toJsonSchema()).toEqual({
    anyOf: [{ type: 'string' }, { type: 'number' }],
  })
})

test('validation: messages, paths, defaults, coercion', () => {
  const r = validate(User.toJsonSchema(), { id: 'x', email: 'a@b.co', extra: 1 }, '/body')
  expect(r.issues).toEqual([{ path: '/body/id', message: 'Invalid uuid' }])
  expect(r.value).toEqual({ id: 'x', email: 'a@b.co', roles: ['user'], extra: 1 })
  const q = s.object({ page: s.integer().min(1), all: s.boolean().optional() }).toJsonSchema()
  expect(validate(q, { page: '2', all: 'true' }, '/query', true).value).toEqual({
    page: 2,
    all: true,
  })
  expect(validate(q, { page: '0x10' }, '/query', true).issues).toEqual([
    { path: '/query/page', message: 'Expected integer' },
  ])
  expect(validate(q, { page: '0' }, '/query', true).issues).toEqual([
    { path: '/query/page', message: 'At least 1' },
  ])
  expect(validate(q, {}, '/query').issues).toEqual([{ path: '/query/page', message: 'Required' }])
  expect(validate(s.string().max(2).toJsonSchema(), '😀😀').issues).toEqual([])
  expect(s.object({ a: s.number() }).strict().parse({ a: 1 })).toEqual({ a: 1 })
  expect(() => s.object({ a: s.number() }).strict().parse({ a: 1, b: 2 })).toThrow(
    '/b: Unknown property',
  )
  const std = s.string()['~standard'].validate(5)
  expect(std).toEqual({ issues: [{ message: 'Expected string', path: [] }] })
})

const ctxFor = (
  url: string,
  init?: RequestInit,
  params: Record<string, string> = {},
): RequestContext =>
  ({
    request: new Request(url, init),
    url: new URL(url),
    params,
    route: { id: new URL(url).pathname },
    locals: {},
  }) as unknown as RequestContext

const getUser = route(
  {
    summary: 'Get a user',
    tags: ['users'],
    params: s.object({ id: s.string().uuid() }),
    query: s.object({ fields: s.array(s.string()).optional(), page: s.integer().default(1) }),
    responses: { 200: User, 404: Problem },
    security: ['bearer'],
  },
  async (_ctx, { params, query }) =>
    Response.json({ id: params.id, page: query.page, fields: query.fields }),
)
const createUser = route({ body: User, responses: { 201: User } }, async (_ctx, { body }) =>
  Response.json(body, { status: 201 }),
)

/** How long `f` takes, in milliseconds. */
const timed = (f: () => unknown): number => {
  const start = performance.now()
  f()
  return performance.now() - start
}

test('number coercion and email format: the same answers, in linear time', () => {
  const num = (v: string) => validate({ type: 'number' }, v, '', true)
  for (const ok of ['0', '-1', '1.', '1.5', '.5', '-.5', '1e3', '1.5E-3', '00012'])
    expect(num(ok)).toEqual({ value: Number(ok), issues: [] })
  for (const bad of ['', '.', '-', '1.2.3', '1e', 'e3', '1x', '+1', '0x10', ' 1'])
    expect(num(bad).issues).toHaveLength(1)
  const email = (v: string) => validate({ type: 'string', format: 'email' }, v).issues.length === 0
  for (const ok of ['a@b.co', 'a.b@c.d.e', 'a@.b.c', 'a@b..c', 'a@..b', 'x@y.z.'])
    expect(email(ok)).toBe(true)
  for (const bad of ['a@b', 'a@b.', 'a@.b', '@b.co', 'a@b@c.d', 'a b@c.d', 'a@b .c', 'a@.'])
    expect(email(bad)).toBe(false)
  // Request input: each took seconds before (the regexes were quadratic on these).
  const n = 100_000
  expect(timed(() => num(`${'0'.repeat(n)}x`))).toBeLessThan(250)
  expect(timed(() => email(`a@${'.'.repeat(n)} `))).toBeLessThan(250)
  expect(timed(() => email(`a@${'a.'.repeat(n)}@`))).toBeLessThan(250)
})

test('route() validates and passes typed input', async () => {
  const id = '123e4567-e89b-12d3-a456-426614174000'
  const ok = await getUser(ctxFor(`http://x/api/users/${id}?fields=a&fields=b`, undefined, { id }))
  expect(await ok.json()).toEqual({ id, page: 1, fields: ['a', 'b'] })
  const bad = await getUser(ctxFor('http://x/api/users/nope?page=x', undefined, { id: 'nope' }))
  expect(bad.status).toBe(400)
  expect(bad.headers.get('content-type')).toBe('application/problem+json')
  expect(await bad.text()).toBe(
    '{"type":"about:blank","title":"Bad Request","status":400,"detail":"The request is invalid.","errors":[{"path":"/params/id","message":"Invalid uuid"},{"path":"/query/page","message":"Expected integer"}]}',
  )
  const noBody = await createUser(ctxFor('http://x/api/users', { method: 'POST' }))
  expect((await noBody.json()).errors).toEqual([{ path: '/body', message: 'Required' }])
  const badJson = await createUser(
    ctxFor('http://x/api/users', {
      method: 'POST',
      body: '{',
      headers: { 'content-type': 'application/json' },
    }),
  )
  expect((await badJson.json()).errors).toEqual([{ path: '/body', message: 'Invalid JSON' }])
  const created = await createUser(
    ctxFor('http://x/api/users', {
      method: 'POST',
      body: JSON.stringify({ id, email: 'a@b.co' }),
      headers: { 'content-type': 'application/json' },
    }),
  )
  expect(created.status).toBe(201)
  expect(await created.json()).toEqual({ id, email: 'a@b.co', roles: ['user'] })
})

const routes = [
  { id: 'api/users/[id]', pattern: '/api/users/[id]', layouts: [], endpoint: { GET: getUser } },
  {
    id: 'api/users',
    pattern: '/api/users',
    layouts: [],
    endpoint: { POST: createUser, GET: async () => new Response('[]') },
  },
  {
    id: 'internal',
    pattern: '/internal/[...rest]',
    layouts: [],
    endpoint: { GET: async () => new Response('') },
  },
  { id: 'about', pattern: '/about', layouts: [] },
] as unknown as RouteDef[]

test('the OpenAPI 3.2 document', () => {
  expect(openapiPath('/a/[x]/[[y]]/[...z]')).toBe('/a/{x}/{y}/{z}')
  expect(openapiPath('/a/[[...opt]]/[b]c[d]')).toBe('/a/{opt}/{b}c{d}')
  // Unclosed `[`: left as is, in linear time (quadratic before).
  expect(openapiPath('/a/[b')).toBe('/a/[b')
  expect(timed(() => openapiPath('['.repeat(100_000)))).toBeLessThan(250)
  const doc = openapiDocument(routes, {
    info: { title: 'T', version: '1' },
    security: { bearer: { type: 'http', scheme: 'bearer' } },
    exclude: ['/internal/*'],
    // biome-ignore lint/suspicious/noExplicitAny: walking the generated document.
  }) as Record<string, any>
  expect(doc.openapi).toBe('3.2.1')
  expect(Object.keys(doc.paths)).toEqual(['/api/users', '/api/users/{id}'])
  const get = doc.paths['/api/users/{id}'].get
  expect(get.operationId).toBe('getApiUsersId')
  expect(get.tags).toEqual(['users'])
  expect(get.security).toEqual([{ bearer: [] }])
  expect(get.parameters[0]).toEqual({
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  expect(get.parameters[1]).toEqual({
    name: 'fields',
    in: 'query',
    required: false,
    schema: { type: 'array', items: { type: 'string' } },
    explode: true,
  })
  expect(get.responses['200'].content['application/json'].schema).toEqual({
    $ref: '#/components/schemas/User',
  })
  expect(get.responses['404'].content['application/problem+json'].schema).toEqual({
    $ref: '#/components/schemas/Problem',
  })
  expect(doc.paths['/api/users'].post.requestBody.required).toBe(true)
  expect(doc.paths['/api/users'].get.responses).toEqual({ default: { description: 'Response' } })
  expect(Object.keys(doc.components.schemas)).toEqual(['Problem', 'User'])
  expect(doc.components.securitySchemes.bearer.scheme).toBe('bearer')
  expect(doc.tags).toEqual([{ name: 'users' }])
  expect(Object.keys(operationSchemas(routes))).toEqual(['GET /api/users/[id]', 'POST /api/users'])
})

test('typed client declarations and calls', async () => {
  const doc = openapiDocument(routes, { info: { title: 'T', version: '1' } })
  const dts = apiDts(doc)
  expect(dts).toContain("declare module 'fyrqo/client'")
  expect(dts).toContain('"/api/users/{id}": {')
  expect(dts).toContain('params: { id: string }')
  expect(dts).toContain('response: ApiSchemas["User"]')
  expect(buildUrl('http://h/', '/a/{id}', { id: 'x y' }, { t: ['1', '2'], n: undefined })).toBe(
    'http://h/a/x%20y?t=1&t=2',
  )
  expect(buildUrl('', '/a/{x}{y}/{z', { x: 1, y: 2 })).toBe('/a/12/{z')
  expect(timed(() => buildUrl('', `/${'{'.repeat(100_000)}`))).toBeLessThan(250)
  const seen: string[] = []
  // biome-ignore lint/suspicious/noExplicitAny: the untyped client.
  const client = createClient<any>({
    baseUrl: 'http://h',
    fetch: (async (url: string, init: RequestInit) => {
      seen.push(`${init.method} ${url} ${init.body ?? ''}`)
      return url.includes('bad')
        ? Response.json({ title: 'Bad Request', detail: 'nope' }, { status: 400 })
        : Response.json({ ok: true })
    }) as typeof fetch,
  })
  expect(await client.post('/a/{id}', { params: { id: '1' }, body: { x: 1 } })).toEqual({
    ok: true,
  })
  expect(seen).toEqual(['POST http://h/a/1 {"x":1}'])
  await expect(client.get('/bad')).rejects.toThrow('nope')
  // A route id and the OpenAPI path of the same endpoint are the same URL.
  seen.length = 0
  await client.get('/api/users/[id]', { params: { id: 'x y' }, query: { n: 1 } })
  await client.get('/api/users/{id}', { params: { id: 'x y' }, query: { n: 1 } })
  await client.get('/docs/[...path]', { params: { path: 'a/b' } })
  await client.get('/[[lang]]/pricing')
  expect(seen).toEqual([
    'GET http://h/api/users/x%20y?n=1 ',
    'GET http://h/api/users/x%20y?n=1 ',
    'GET http://h/docs/a/b ',
    'GET http://h/pricing ',
  ])
})

test("operations.json lists search schemas: the page's, else the endpoint's", () => {
  const search = s.object({ page: s.integer().default(1) })
  const ops = operationSchemas([
    { id: 'a', pattern: '/a', layouts: [], page: { default: () => null as never, search } },
    { id: 'b', pattern: '/b', layouts: [], endpoint: { search, GET: () => new Response() } },
    { id: 'c', pattern: '/c', layouts: [], endpoint: { GET: () => new Response() } },
  ])
  expect(ops).toEqual({
    'SEARCH /a': { query: search.toJsonSchema() },
    'SEARCH /b': { query: search.toJsonSchema() },
  })
})

// Compiling the official meta-schema with Ajv is heavy: under a loaded preflight it passed Bun's 5 s default.
test('the document validates against the official OpenAPI 3.2 schema', async () => {
  const { default: Ajv2020 } = await import('ajv/dist/2020.js')
  // Ajv resolves `$dynamicRef` to the wrong scope; this schema has a single `meta` anchor
  // (`#/$defs/schema`), so a plain `$ref` to it is equivalent.
  const text = await Bun.file(new URL('./fixtures/openapi-3.2.schema.json', import.meta.url)).text()
  const schema = JSON.parse(text.replaceAll('"$dynamicRef": "#meta"', '"$ref": "#/$defs/schema"'))
  const ajv = new Ajv2020({ strict: false, validateFormats: false })
  const check = ajv.compile(schema)
  const doc = openapiDocument(routes, {
    info: { title: 'T', version: '1', license: { name: 'MIT', identifier: 'MIT' } },
    servers: [{ url: 'https://api.example.com' }],
    security: { bearer: { type: 'http', scheme: 'bearer' } },
    webhooks: { 'user.created': { payload: User, summary: 'A user signed up' } },
  })
  const ok = check(doc)
  expect(check.errors ?? []).toEqual([])
  expect(ok).toBe(true)
}, 60_000)
