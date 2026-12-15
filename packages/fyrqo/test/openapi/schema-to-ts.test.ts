import { expect, test } from 'bun:test'
import { openapiVersion } from '#openapi/client-types'
import { schemaToTs, type TsContext, toTs } from '#openapi/types'

const ctx = (doc: Record<string, unknown> = {}, defaults = false): TsContext => ({
  doc,
  named: (n) => `S[${JSON.stringify(n)}]`,
  defaults,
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
