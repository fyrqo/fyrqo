import { describe, expect, test } from 'bun:test'
import type { StandardSchemaV1 } from '../../src/config/standard-schema.ts'
import { openapiDocument, operationSchemas, schemaGaps } from '../../src/openapi/document.ts'
import { parseSearch, route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { resolveSchema, type, useJsonSchemaConverter } from '../../src/openapi/source.ts'
import type { RouteDef } from '../../src/router/index.ts'
import type { RequestContext } from '../../src/router/types.ts'

/** What a library such as Zod 4 gives: a Standard Schema that also implements Standard JSON Schema. */
function library<T>(
  check: (v: unknown) => { value: T } | { issues: { message: string; path?: PropertyKey[] }[] },
  json?: Record<string, unknown>,
): StandardSchemaV1<T> {
  const std = {
    version: 1 as const,
    vendor: 'lib',
    validate: check,
    ...(json ? { jsonSchema: { input: () => json, output: () => json } } : {}),
  }
  return { '~standard': std }
}

test('callable Standard Schemas keep their own validator and resolve their schema once', async () => {
  let reads = 0
  const schema = Object.assign(() => {}, {
    id: 'local',
    '~standard': {
      version: 1 as const,
      vendor: 'library',
      jsonSchema: {
        input: () => {
          reads++
          return { type: 'integer' }
        },
      },
      validate: (value: unknown) => ({ value }),
    },
  })
  const result = resolveSchema(schema)
  expect(result.origin).toBe('standard')
  expect(await result.check('4', '/body', true)).toEqual({ value: 4, issues: [] })
  expect(resolveSchema(schema)).toBe(result)
  expect(reads).toBe(1)
})

const page = library<{ page: number; tags?: string[] }>(
  (v) => {
    const o = v as { page?: unknown; tags?: unknown }
    if (typeof o?.page !== 'number' || o.page < 1)
      return { issues: [{ message: 'page must be 1 or more', path: ['page'] }] }
    return { value: { page: o.page, ...(o.tags ? { tags: o.tags as string[] } : {}) } }
  },
  {
    type: 'object',
    properties: { page: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } },
    required: ['page'],
  },
)

/** A rule with no JSON Schema form (a refinement). */
const even = library<{ n: number }>((v) => {
  const n = (v as { n?: unknown })?.n
  return typeof n === 'number' && n % 2 === 0
    ? { value: { n } }
    : { issues: [{ message: 'not even', path: ['n'] }] }
})

const ctx = (url: string, init?: RequestInit): RequestContext => {
  const request = new Request(url, init)
  return { request, url: new URL(url), params: {}, route: { id: '/' } } as unknown as RequestContext
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('any schema in route()', () => {
  test('a Standard Schema with JSON Schema: query strings are coerced by it, then the library decides', async () => {
    const get = route({ query: page }, async (_c, { query }) => Response.json(query))
    expect(await (await get(ctx('http://x/?page=2&tags=a&tags=b'))).json()).toEqual({
      page: 2,
      tags: ['a', 'b'],
    })
    const bad = await get(ctx('http://x/?page=0'))
    expect(bad.status).toBe(400)
    expect((await bad.json()).errors).toEqual([
      { path: '/query/page', message: 'page must be 1 or more' },
    ])
  })

  test('validation only (no JSON Schema): the library validates the body, and its own optionality counts', async () => {
    const post = route({ body: even }, async (_c, { body }) => Response.json(body))
    expect(await (await post(ctx('http://x/', json({ n: 4 })))).json()).toEqual({ n: 4 })
    const bad = await post(ctx('http://x/', json({ n: 3 })))
    expect((await bad.json()).errors).toEqual([{ path: '/body/n', message: 'not even' }])
    // The library refuses undefined: a missing body is invalid.
    expect((await post(ctx('http://x/', { method: 'POST' }))).status).toBe(400)
  })

  test('a JSON Schema object (TypeBox, a generated file): validated by Fyrqo, typed from `as const`', async () => {
    const Body = {
      type: 'object',
      properties: { name: { type: 'string', minLength: 1 }, age: { type: 'integer' } },
      required: ['name'],
    } as const
    const post = route({ body: Body }, async (_c, { body }) => {
      const name: string = body.name
      const age: number | undefined = body.age
      return Response.json({ name, age })
    })
    expect(await (await post(ctx('http://x/', json({ name: 'a', age: 3 })))).json()).toEqual({
      name: 'a',
      age: 3,
    })
    expect((await post(ctx('http://x/', json({ name: '' })))).status).toBe(400)
  })

  test('type<T>(): no validation, the type only', async () => {
    const post = route({ body: type<{ id: string }>() }, async (_c, { body }) => {
      const id: string = body.id
      return Response.json({ id })
    })
    expect(await (await post(ctx('http://x/', json({ id: 'x', extra: 1 })))).json()).toEqual({
      id: 'x',
    })
  })

  test('s.* builds its JSON Schema once, not per request or per parse', async () => {
    const schema = s.object({ q: s.string() })
    let built = 0
    const toJson = schema.toJsonSchema.bind(schema)
    schema.toJsonSchema = (emit) => {
      built++
      return toJson(emit)
    }
    const get = route({ query: schema }, async () => new Response('ok'))
    for (let i = 0; i < 5; i++) await get(ctx('http://x/?q=a'))
    for (let i = 0; i < 5; i++) schema.parse({ q: 'a' })
    expect(built).toBe(1)
  })

  test('search: a Standard Schema, with bad keys dropped unless strict', async () => {
    const r = await parseSearch(page, new URLSearchParams('page=0'))
    expect('response' in r).toBe(true)
    const ok = await parseSearch(page, new URLSearchParams('page=3'))
    expect(ok).toEqual({ value: { page: 3 } })
  })
})

describe('the document and the Rust runtime', () => {
  const routes = (endpoint: Record<string, unknown>): RouteDef[] =>
    [{ pattern: '/x', endpoint }] as unknown as RouteDef[]

  test('a library schema with JSON Schema documents it; one without is {} and a gap for the Rust runtime', () => {
    const r = routes({
      GET: route({ query: page }, async () => new Response()),
      POST: route({ body: even }, async () => new Response()),
      PUT: route({ body: type<{ a: 1 }>() }, async () => new Response()),
    })
    const doc = openapiDocument(r, { info: { title: 't', version: '1' } }) as {
      paths: Record<
        string,
        Record<
          string,
          {
            parameters?: { name: string }[]
            requestBody?: { content: Record<string, { schema: unknown }> }
          }
        >
      >
    }
    expect(doc.paths['/x']?.get?.parameters?.map((p) => p.name)).toEqual(['page', 'tags'])
    expect(doc.paths['/x']?.post?.requestBody?.content['application/json']?.schema).toEqual({})
    expect(operationSchemas(r)['GET /x']?.query).toEqual(resolveSchema(page).json)
    expect(schemaGaps(r)).toEqual(['POST /x body', 'PUT /x body'])
  })

  test('api.toJsonSchema: the app converter fills a gap', () => {
    useJsonSchemaConverter((schema) => (schema === even ? { type: 'object' } : undefined))
    try {
      const r = routes({ POST: route({ body: even }, async () => new Response()) })
      expect(schemaGaps(r)).toEqual([])
      expect(operationSchemas(r)['POST /x']?.body).toEqual({ type: 'object' })
    } finally {
      useJsonSchemaConverter(undefined)
    }
  })
})
