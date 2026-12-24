import { expect, test } from 'bun:test'
import { openapiVersion, operationsOf } from '#openapi/client-types'
import { schemaToTs, type TsContext, toTs } from '#openapi/types'

const ctx = (doc: Record<string, unknown> = {}, defaults = false, sent = false): TsContext => ({
  doc,
  named: (n) => `S[${JSON.stringify(n)}]`,
  defaults,
  sent,
  open: new Set(),
})
const ts = (s: unknown, doc?: Record<string, unknown>) => toTs(s, '', ctx(doc))

test('JSON Schema keywords as TS types', () => {
  const cases: [unknown, string][] = [
    [{}, 'unknown'],
    [true, 'unknown'],
    [false, 'never'],
    [{ type: 'integer' }, 'number'],
    [{ type: ['string', 'null'] }, 'string | null'],
    [{ type: 'string', nullable: true }, 'string | null'],
    [{ enum: ['a', 1, null] }, '"a" | 1 | null'],
    [{ const: 'x' }, '"x"'],
    [{ anyOf: [{ type: 'string' }, { type: 'number' }] }, 'string | number'],
    [
      { oneOf: [{ $ref: '#/components/schemas/A' }, { $ref: '#/components/schemas/B' }] },
      'S["A"] | S["B"]',
    ],
    [
      { allOf: [{ $ref: '#/components/schemas/A' }, { $ref: '#/components/schemas/B' }] },
      'S["A"] & S["B"]',
    ],
    // A union inside an intersection or an array keeps its parentheses.
    [
      {
        allOf: [
          { oneOf: [{ type: 'string' }, { type: 'number' }] },
          { $ref: '#/components/schemas/A' },
        ],
      },
      '(string | number) & S["A"]',
    ],
    [{ type: 'array', items: { type: ['string', 'null'] } }, '(string | null)[]'],
    [{ type: 'array' }, 'unknown[]'],
    [
      { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false },
      '[string, number]',
    ],
    [{ prefixItems: [{ type: 'string' }], items: { type: 'boolean' } }, '[string, ...boolean[]]'],
    [{ type: 'object' }, 'Record<string, unknown>'],
    [{ type: 'object', additionalProperties: false }, 'Record<string, never>'],
    [{ type: 'object', additionalProperties: { type: 'number' } }, '{ [key: string]: number }'],
    [{ type: 'object', additionalProperties: true }, 'Record<string, unknown>'],
    [
      {
        type: 'object',
        properties: { a: { type: 'string' } },
        additionalProperties: { type: 'number' },
      },
      '{\n  a?: string\n  [key: string]: unknown\n}',
    ],
    [
      { type: 'object', properties: { 'a-b': { type: 'string' } }, required: ['a-b'] },
      '{\n  "a-b": string\n}',
    ],
    // `type: object` next to `oneOf` says nothing more.
    [{ type: 'object', oneOf: [{ $ref: '#/components/schemas/A' }] }, 'S["A"]'],
    [{ $ref: 'other.json#/Thing' }, 'unknown'],
    [{ $ref: '#/components/schemas/A%20B' }, 'S["A B"]'],
  ]
  for (const [schema, type] of cases) expect([schema, ts(schema)]).toEqual([schema, type])
})

test('a pointer into a schema is followed; a cycle through pointers stays unknown', () => {
  const doc = {
    components: {
      schemas: {
        A: { type: 'object', properties: { name: { type: 'string' } } },
        Loop: {
          type: 'object',
          properties: { next: { $ref: '#/components/schemas/Loop/properties/next' } },
        },
      },
    },
    $defs: { id: { type: 'integer' } },
  }
  expect(ts({ $ref: '#/components/schemas/A/properties/name' }, doc)).toBe('string')
  expect(ts({ $ref: '#/$defs/id' }, doc)).toBe('number')
  expect(ts({ $ref: '#/components/schemas/Loop/properties/next' }, doc)).toBe('unknown')
})

test("the app's own declarations keep a field with a default present; a client's don't", () => {
  const s = { type: 'object', properties: { page: { type: 'integer', default: 1 } } }
  expect(schemaToTs(s)).toBe('{\n  page: number\n}')
  expect(toTs(s, '', ctx({}, false))).toBe('{\n  page?: number\n}')
  expect(schemaToTs({ $ref: '#/components/schemas/User' })).toBe('ApiSchemas["User"]')
})

test('a required field that is read-only or write-only is required in one direction', () => {
  const s = {
    type: 'object',
    properties: {
      id: { type: 'string', readOnly: true },
      password: { $ref: '#/$defs/secret' },
      page: { type: 'integer', default: 1 },
    },
    required: ['id', 'password'],
  }
  const doc = { $defs: { secret: { type: 'string', writeOnly: true } } }
  expect(toTs(s, '', ctx(doc))).toBe('{\n  id: string\n  password?: string\n  page?: number\n}')
  expect(toTs(s, '', ctx(doc, false, true))).toBe(
    '{\n  id?: string\n  password: string\n  page?: number\n}',
  )
  // What the app's own handler gets has each default, and what a call sends may leave it out.
  expect(toTs(s, '', ctx(doc, true))).toContain('page: number')
  expect(toTs(s, '', ctx(doc, true, true))).toContain('page?: number')
})

test('the operations of a document, and those with a body that the client does not send', () => {
  const body = (type: string) => ({ requestBody: { content: { [type]: {} } } })
  const paths = {
    '/a': { $ref: '#/components/pathItems/A' },
    '/b': { get: body('text/csv'), put: body('application/merge-patch+json') },
  }
  const pathItems = { A: { get: {}, post: body('text/csv'), patch: body('application/xml') } }
  expect(operationsOf({ paths, components: { pathItems } })).toEqual({
    operations: 5,
    unsent: ', 2 with a body the client does not send (text/csv, application/xml)',
  })
  expect(operationsOf({})).toEqual({ operations: 0, unsent: '' })
})

test('OpenAPI 3.0, 3.1 and 3.2 are read; Swagger 2 and others are not', () => {
  expect(openapiVersion({ openapi: '3.0.3' })).toEqual({ version: '3.0' })
  expect(openapiVersion({ openapi: '3.1.0' })).toEqual({ version: '3.1' })
  expect(openapiVersion({ openapi: '3.2.0' })).toEqual({ version: '3.2' })
  expect(openapiVersion({ swagger: '2.0' })).toMatchObject({
    error: expect.stringContaining('Swagger 2.0'),
  })
  expect(openapiVersion({ openapi: '4.0.0' })).toMatchObject({ error: expect.any(String) })
  expect(openapiVersion([])).toMatchObject({ error: 'not a JSON or YAML object' })
})
