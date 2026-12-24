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

  test('validation only: a repeated field of a form or a query is a list', async () => {
    const tags = library<{ tag: string[] }>((v) => {
      const { tag } = v as { tag: unknown }
      return Array.isArray(tag) ? { value: { tag } } : { issues: [{ message: 'No list' }] }
    })
    const post = route({ body: tags, query: tags }, (_c, input) => Response.json(input))
    const form = new FormData()
    form.append('tag', 'a')
    form.append('tag', 'b')
    for (const body of [form, new URLSearchParams('tag=a&tag=b')]) {
      const answer = await post(ctx('http://x/?tag=a&tag=b', { method: 'POST', body }))
      expect(await answer.json()).toEqual({
        params: {},
        query: { tag: ['a', 'b'] },
        body: { tag: ['a', 'b'] },
      })
    }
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

describe("a library's JSON Schema says what its values are, the library checks them", () => {
  /** What the library is given for `query`, by its JSON Schema. */
  const given = async (query: string, schema: Record<string, unknown>): Promise<unknown> => {
    const seen: unknown[] = []
    const all = library((value) => {
      seen.push(value)
      return { value }
    }, schema)
    const answer = await route({ query: all }, () => new Response())(ctx(`http://x/?${query}`))
    expect(answer.status).toBe(200)
    return seen.at(-1)
  }
  const number = { type: 'number' }

  test('rules Fyrqo does not check stop neither the start nor a request', async () => {
    const body = library<{ n: number }>(
      (v) =>
        (v as { n: number }).n % 5 === 0
          ? { value: v as { n: number } }
          : { issues: [{ message: 'Steps of five', path: ['n'] }] },
      {
        type: 'object',
        properties: {
          n: { type: 'number', multipleOf: 5, placeholder: 'five' },
          prices: { type: 'object', propertyNames: { minLength: 1 }, additionalProperties: number },
          pair: { type: 'array', prefixItems: [number, number], items: false },
        },
      },
    )
    const post = route({ body }, (_, i) => Response.json(i.body))
    expect(await (await post(ctx('http://x/', json({ n: 10, pair: [1, 2] })))).json()).toEqual({
      n: 10,
      pair: [1, 2],
    })
    const bad = await post(ctx('http://x/', json({ n: 7 })))
    expect((await bad.json()).errors).toEqual([{ path: '/body/n', message: 'Steps of five' }])
  })

  test('text becomes the type asked for, also in tuples, unions and by the pattern of a name', async () => {
    const field = async (query: string, v: Record<string, unknown>) =>
      Reflect.get(Object(await given(query, { type: 'object', properties: { v } })), 'v')
    expect(await field('v=10', { type: 'number', multipleOf: 5 })).toBe(10)
    const pair = { type: 'array', prefixItems: [{ type: 'string' }, number] }
    expect(await field('v=1&v=2', pair)).toEqual(['1', 2])
    expect(await field('v=1&v=2&v=3', { ...pair, items: { type: 'integer' } })).toEqual(['1', 2, 3])
    // The same in older drafts.
    const older = { type: 'array', items: [{ type: 'string' }, number], additionalItems: number }
    expect(await field('v=1&v=2&v=3', older)).toEqual(['1', 2, 3])
    const orNull = { anyOf: [{ type: 'array', items: number }, { type: 'null' }] }
    expect(await field('v=1', orNull)).toEqual([1])
    // The branch that takes the texts is the one, also when the rules of another are not known.
    const closed = { ...pair, items: false }
    expect(await field('v=1&v=2', { anyOf: [closed, { type: 'null' }] })).toEqual(['1', 2])
    const lists = { anyOf: [closed, { type: 'array', items: { type: 'string' } }] }
    expect(await field('v=1&v=2', lists)).toEqual(['1', 2])
    expect(await field('v=a&v=b', lists)).toEqual(['a', 'b'])
    // Two kinds of text, beside a rule Fyrqo does not check.
    const texts = {
      type: 'array',
      uniqueItems: true,
      items: { oneOf: [{ const: 'a' }, { minLength: 2 }] },
    }
    expect(await field('v=a&v=bc', texts)).toEqual(['a', 'bc'])
    // Written for another flag than `u`.
    expect(await field('v=a-b', { type: 'string', pattern: '^[\\w-.]+$' })).toBe('a-b')

    const names = { type: 'object', patternProperties: { '^n-': number } }
    expect(await given('n-a=1&b=2', names)).toEqual({ 'n-a': 1, b: '2' })
    const record = { type: 'object', propertyNames: { enum: ['a'] }, additionalProperties: number }
    expect(await given('a=1', record)).toEqual({ a: 1 })
    const kind = (name: string, n: unknown) => ({ properties: { kind: { const: name }, n } })
    const kinds = { oneOf: [kind('a', number), kind('b', { type: 'string', multipleOf: 1 })] }
    expect(await given('kind=a&n=1', kinds)).toEqual({ kind: 'a', n: 1 })
    expect(await given('kind=b&n=1', kinds)).toEqual({ kind: 'b', n: '1' })
    // Defaults are the library's, and a schema that only names itself says nothing about the text.
    expect(await given('', { properties: { n: { type: 'number', default: 1 } } })).toEqual({})
    const itself = { properties: { n: number }, anyOf: [{ $ref: '#' }] }
    expect(await given('n=1', itself)).toEqual({ n: '1' })
  })

  test('its own messages arrive, for every field at once and for the branch that was meant', async () => {
    const user = library<{ email: string; n: number }>(
      (v) => {
        const { email, n } = v as Record<string, unknown>
        const issues = [
          ...(email === 'a@b.co' ? [] : [{ message: 'Not an address', path: ['email'] }]),
          ...(typeof n === 'number' && n > 4 ? [] : [{ message: `Five, not ${n}`, path: ['n'] }]),
        ]
        return issues.length ? { issues } : { value: { email: 'a@b.co', n: Number(n) } }
      },
      {
        type: 'object',
        properties: {
          email: { type: 'string', pattern: '@.+\\.' },
          n: { oneOf: [{ type: 'integer', minimum: 5 }, { type: 'boolean' }] },
        },
        required: ['email', 'n'],
      },
    )
    const get = route({ query: user }, (_, { query }) => Response.json(query))
    const errors = async (query: string) =>
      (await (await get(ctx(`http://x/?${query}`))).json()).errors
    expect(await errors('email=a@b.co&n=5')).toBeUndefined()
    expect(await errors('email=ann&n=3')).toEqual([
      { path: '/query/email', message: 'Not an address' },
      { path: '/query/n', message: 'Five, not 3' },
    ])
    expect(await errors('n=x')).toEqual([
      { path: '/query/email', message: 'Not an address' },
      { path: '/query/n', message: 'Five, not x' },
    ])
  })

  test('text of no type asked for is refused, also when the library would guess', async () => {
    const guess = library<{ on: boolean }>(
      (v) => ({ value: { on: Boolean((v as { on?: unknown }).on) } }),
      { type: 'object', properties: { on: { type: 'boolean' } } },
    )
    const get = route({ query: guess }, (_, { query }) => Response.json(query))
    expect(await (await get(ctx('http://x/?on=false'))).json()).toEqual({ on: false })
    const bad = await get(ctx('http://x/?on=0'))
    expect([bad.status, (await bad.json()).errors]).toEqual([
      400,
      [{ path: '/query/on', message: 'Expected boolean' }],
    ])
  })

  test('a library is not asked about a query with a hundred wrong values', async () => {
    let asked = 0
    // Also with a rule Fyrqo does not check.
    for (const rule of [{}, { uniqueItems: true }]) {
      const many = library(
        (value) => {
          asked++
          return { value }
        },
        { type: 'object', properties: { n: { type: 'array', items: number, ...rule } } },
      )
      const get = route({ query: many }, () => new Response())
      const bad = await get(ctx(`http://x/?${'n=x&'.repeat(500)}`))
      expect((await bad.json()).errors).toHaveLength(100)
    }
    expect(asked).toBe(0)
  })
})

describe('a body with many wrong values', () => {
  /** A library that makes an issue for each item that `wrong` refuses, and counts the items it looks at. */
  function items(wrong: (x: unknown) => boolean) {
    let seen = 0
    const schema = library(
      (v) => {
        const { list, name } = v as { list: unknown[]; name?: unknown }
        const issues = list.flatMap((x, i) => {
          seen++
          return wrong(x) ? [{ message: `No text: ${x}`, path: ['list', i] }] : []
        })
        if (!name) issues.push({ message: 'No name', path: ['name'] })
        return issues.length ? { issues } : { value: v }
      },
      {
        type: 'object',
        properties: {
          list: { type: 'array', items: { type: 'string' } },
          name: { type: 'string' },
        },
        required: ['list', 'name'],
      },
    )
    const post = route({ body: schema }, () => new Response())
    return async (list: unknown[]) => {
      seen = 0
      const answer = await post(ctx('http://x/', json({ list, name: 'a' })))
      const { errors = [] } = answer.status === 400 ? await answer.json() : {}
      return { status: answer.status, seen, errors }
    }
  }
  const numbers = Array(40_000).fill(1)

  test('the library is asked about the first hundred, and answers in its own words', async () => {
    const send = items((x) => typeof x !== 'string')
    const all = await send(numbers)
    expect([all.status, all.seen, all.errors.length]).toEqual([400, 100, 100])
    // The name after them is not missing: it was only not looked at.
    expect(all.errors.at(-1)).toEqual({ path: '/body/list/99', message: 'No text: 1' })
    const late = await send([...Array(300).fill('a'), ...numbers])
    expect([late.status, late.seen, late.errors[0].path]).toEqual([400, 400, '/body/list/300'])
    // Fewer than an answer lists: the library sees them all.
    expect(await send([...Array(20_000).fill('a'), 1])).toMatchObject({ status: 400, seen: 20_001 })
    // A body of a usual size is the library's alone.
    expect(await send(Array(500).fill(1))).toMatchObject({ status: 400, seen: 500 })
  })

  test('what the library takes although its JSON Schema does not is taken', async () => {
    const takesAll = items(() => false)
    expect(await takesAll(numbers)).toEqual({ status: 200, seen: 40_100, errors: [] })
  })
})

describe('the document and the Rust runtime', () => {
  const routes = (endpoint: Record<string, unknown>): RouteDef[] =>
    [{ pattern: '/x', endpoint }] as unknown as RouteDef[]

  test('a query of several shapes: each field with what every shape says about it', () => {
    const query = s.union([
      s.object({ kind: s.literal('a'), v: s.integer(), page: s.integer().optional() }),
      s.object({ kind: s.literal('b'), v: s.string(), page: s.integer().optional() }),
      s.object({ kind: s.literal('c'), w: s.string() }),
    ])
    const doc = openapiDocument(routes({ GET: route({ query }, () => new Response()) }), {
      info: { title: 't', version: '1' },
    }) as { paths: Record<string, { get: { parameters: unknown[] } }> }
    const text = (name: string) => ({ type: 'string', const: name })
    expect(doc.paths['/x']?.get.parameters).toEqual([
      {
        name: 'kind',
        in: 'query',
        required: true,
        schema: { anyOf: [text('a'), text('b'), text('c')] },
      },
      {
        name: 'v',
        in: 'query',
        required: false,
        schema: { anyOf: [{ type: 'integer' }, { type: 'string' }] },
      },
      { name: 'page', in: 'query', required: false, schema: { type: 'integer' } },
      { name: 'w', in: 'query', required: false, schema: { type: 'string' } },
    ])
  })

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
