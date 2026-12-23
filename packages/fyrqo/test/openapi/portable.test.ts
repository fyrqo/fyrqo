import { expect, test } from 'bun:test'
import { createHandler } from '#server'
import { queryValues } from '../../src/openapi/fields.ts'
import { buildUrl, openapiDocument, route, s } from '../../src/openapi/index.ts'
import type { Schema } from '../../src/openapi/schema.ts'
import { pointer } from '../../src/openapi/types.ts'
import { validate } from '../../src/openapi/validate.ts'

test('nullable preserves enum, literal, optional and default semantics', () => {
  const schemas: Schema<unknown>[] = [
    s.enum(['a', 'b']),
    s.literal('a'),
    s.string(),
    s.integer(),
    s.boolean(),
    s.array(s.number()),
    s.object({}),
  ]
  for (const value of schemas) expect(value.nullable().parse(null)).toBe(null)
  const body = s.object({
    name: s.string().optional().nullable(),
    page: s.integer().default(1).nullable(),
  })
  expect(body.parse({})).toEqual({ page: 1 })
  expect(body.toJsonSchema().required).toBeUndefined()
  expect(body.parse({ name: null, page: null })).toEqual({ name: null, page: null })
})

test('local references, boolean schemas and compound constraints run with their siblings', () => {
  const schema = { anyOf: [{ type: 'integer' }, { type: 'string' }], not: { const: 0 }, minimum: 2 }
  for (const item of [0, 1]) expect(validate(schema, item).issues).toHaveLength(1)
  expect(validate(schema, 2).issues).toEqual([])
  expect(validate({ oneOf: [true, true] }, 1).issues).toHaveLength(1)
  expect(
    validate(
      { $defs: { name: { type: 'string' } }, allOf: [{ $ref: '#/$defs/name' }, { minLength: 2 }] },
      'x',
    ).issues,
  ).toHaveLength(1)
  expect(() => validate({ anyOf: [{ $ref: '#' }, { $ref: '#' }] }, 1)).toThrow('recursive')
  for (const key of ['prefixItems', 'patternProperties', 'multipleOf', 'uniqueItems'])
    expect(() => route({ body: { [key]: true } }, () => new Response())).toThrow(key)
})

test('bounds diagnostics, stops at maxItems and rejects unsafe numbers without serializing nested inputs', () => {
  const list = Array(2000).fill(1)
  expect(validate({ items: false }, list).issues).toHaveLength(100)
  expect(validate({ maxItems: 1, items: false }, list).issues).toHaveLength(1)
  for (const value of ['9007199254740993', 9007199254740992, Number.POSITIVE_INFINITY])
    expect(validate({ type: 'integer' }, value, '', true).issues).toHaveLength(1)
  let nested: unknown = 1
  for (let i = 0; i < 10000; i++) nested = [nested]
  expect(validate({ const: 'ok' }, nested).issues).toHaveLength(1)
})

test('query records, strict shapes, unions and browser forms retain their intended fields', async () => {
  const raw = (q: Record<string, unknown>) => queryValues(q, new URLSearchParams('x=1&y=a'))
  const record = s.record(s.string()).toJsonSchema()
  expect(raw(record)).toEqual({ x: '1', y: 'a' })
  const strict = s.object({ x: s.string() }).strict().toJsonSchema()
  expect(validate(strict, raw(strict)).issues).toHaveLength(1)
  expect(raw({ anyOf: [strict, { properties: { y: { type: 'string' } } }] })).toEqual({
    x: '1',
    y: 'a',
  })
  const either = { oneOf: [strict, { type: 'object', required: ['y'] }] }
  const GET = route({ query: either }, (_, { query }) => Response.json(query))
  expect(() => route({ query: s.string() }, () => new Response())).toThrow('object')
  const POST = route(
    {
      body: s.object({
        age: s.integer().optional(),
        check: s.boolean(),
        tags: s.array(s.string()),
        photo: s.file().optional(),
      }),
    },
    (_, v) => Response.json(v.body),
  )
  const handle = createHandler({
    routes: [{ id: '', pattern: '/', layouts: [], endpoint: { GET, POST } }],
    manifest: { islands: {}, loader: '' },
  })
  expect(await (await handle(new Request('https://host/?y=a'))).json()).toEqual({ y: 'a' })
  const form = new FormData()
  form.set('age', '')
  form.set('check', 'on')
  form.append('tags', 'x')
  form.append('tags', 'y')
  form.set('photo', new File([], ''))
  const res = await handle(new Request('https://host/', { method: 'POST', body: form }))
  expect(await res.json()).toEqual({ check: true, tags: ['x', 'y'] })
})

test('the client rejects missing and traversal segments in both path syntaxes', () => {
  for (const path of ['/x/{id}', '/x/[id]', '/x/[...id]']) {
    expect(() => buildUrl('', path)).toThrow()
    for (const id of ['.', '..']) expect(() => buildUrl('', path, { id })).toThrow()
  }
  expect(() => buildUrl('', '/x/[...id]', { id: 'a/../b' })).toThrow()
})

test('documents query and search fields, renumbers colliding identifiers and resolves recursive schemas', () => {
  const shape = {
    type: 'object',
    properties: { child: { $ref: '#' }, name: { $ref: '#/$defs/title' } },
    $defs: { title: { type: 'string' } },
  }
  const item = s.string().named('Item')
  const GET = route(
    {
      query: s.object({ q: s.string() }),
      responses: { 200: shape, 400: item, 401: item.describe('Missing') },
    },
    () => new Response(),
  )
  const doc = openapiDocument(
    ['/user-list', '/user/[list]', '/user/list', '/user/[...rest]'].map((pattern) => ({
      id: pattern,
      pattern,
      layouts: [],
      endpoint: { GET, search: s.object({ page: s.integer() }) },
    })),
    { info: { title: 'example', version: '1' } },
  )
  const json = JSON.stringify(doc)
  const ids = Array.from(json.matchAll(/"operationId":"([^"]+)"/g), (m) => m[1])
  expect(ids).toHaveLength(3)
  expect(new Set(ids).size).toBe(ids.length)
  expect(json).toContain('"name":"page"')
  expect(json).toContain('"name":"q"')
  for (const ref of json.matchAll(/"\$ref":"([^"]+)"/g))
    expect(pointer(doc, ref[1] ?? '')).toBeDefined()
})
