import { expect, test } from 'bun:test'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import { validate } from '../../src/openapi/validate.ts'
import { createHandler } from '../../src/server/handler.ts'

test('every builder emits its JSON Schema keyword', () => {
  const cases: [{ toJsonSchema(): unknown }, unknown][] = [
    [
      s
        .string()
        .min(1)
        .max(9)
        .length(3)
        .pattern(/a+/)
        .format('x')
        .describe('d')
        .example('aaa')
        .deprecated(),
      {
        type: 'string',
        minLength: 3,
        maxLength: 3,
        pattern: 'a+',
        format: 'x',
        description: 'd',
        examples: ['aaa'],
        deprecated: true,
      },
    ],
    [s.string().email(), { type: 'string', format: 'email' }],
    [s.string().uuid(), { type: 'string', format: 'uuid' }],
    [s.string().url(), { type: 'string', format: 'uri' }],
    [s.string().datetime(), { type: 'string', format: 'date-time' }],
    [s.string().date(), { type: 'string', format: 'date' }],
    [
      s.number().min(0).max(5).gt(-1).lt(6),
      { type: 'number', minimum: 0, maximum: 5, exclusiveMinimum: -1, exclusiveMaximum: 6 },
    ],
    [s.boolean(), { type: 'boolean' }],
    [s.null(), { type: 'null' }],
    [s.unknown(), {}],
    [s.literal('x'), { type: 'string', const: 'x' }],
    [s.literal(null), { type: 'null', const: null }],
    [s.enum(['a', 1]), { type: ['string', 'number'], enum: ['a', 1] }],
    [
      s.array(s.string()).min(1).max(2),
      { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 2 },
    ],
    [s.record(s.number()), { type: 'object', additionalProperties: { type: 'number' } }],
    [s.json({ type: 'string' }), { type: 'string' }],
    [s.string().nullable(), { type: ['string', 'null'] }],
    [s.integer().default(3), { type: 'integer', default: 3 }],
  ]
  for (const [schema, json] of cases) expect(schema.toJsonSchema()).toEqual(json)
})

test('every builder reads its value from the text of a path, a query and a form', async () => {
  const kinds: [{ toJsonSchema(): unknown } & Parameters<typeof s.array>[0], string, unknown][] = [
    [s.string(), '1', '1'],
    [s.number(), '1.5', 1.5],
    [s.integer(), '1', 1],
    [s.boolean(), 'true', true],
    [s.null(), '', null],
    [s.enum([1, 2]), '2', 2],
    [s.literal('1'), '1', '1'],
    [s.literal(1), '1', 1],
    [s.literal(true), 'on', true],
    [s.literal(null), '', null],
    [s.union([s.literal(1), s.literal('a')]), '1', 1],
    [s.array(s.integer()), '1', [1]],
    [s.unknown(), '1', '1'],
  ]
  for (const [kind, text, value] of kinds) {
    const v = s.object({ v: kind })
    const POST = route({ params: v, query: v, body: v }, (_, input) => Response.json(input))
    const handle = createHandler({
      routes: [{ id: '/[v]', pattern: '/[v]', layouts: [], endpoint: { POST } }],
      manifest: { islands: {}, loader: '' },
    })
    // A path has no empty segment.
    const request = new Request(`https://host/${text || '-'}?v=${text}`, {
      method: 'POST',
      body: new URLSearchParams({ v: text }),
    })
    const got = await (await handle(request)).json()
    const label = JSON.stringify(kind.toJsonSchema())
    if (text)
      expect([label, got]).toEqual([
        label,
        { params: { v: value }, query: { v: value }, body: { v: value } },
      ])
    else
      expect([label, got.errors]).toEqual([
        label,
        [{ path: '/params/v', message: 'Expected null' }],
      ])
  }
})

test('builders validate what they describe', () => {
  const issues = (schema: { '~standard': { validate(v: unknown): unknown } }, v: unknown) =>
    ((schema['~standard'].validate(v) as { issues?: unknown[] }).issues ?? []).length
  expect(issues(s.string().email(), 'a@b.co')).toBe(0)
  expect(issues(s.string().email(), 'nope')).toBe(1)
  expect(issues(s.string().uuid(), 'x')).toBe(1)
  expect(issues(s.string().url(), 'https://www.fyrqo.com')).toBe(0)
  expect(issues(s.string().length(2), 'abc')).toBe(1)
  expect(issues(s.number().gt(1), 1)).toBe(1)
  expect(issues(s.number().lt(1), 0)).toBe(0)
  expect(issues(s.array(s.string()).max(1), ['a', 'b'])).toBe(1)
  expect(issues(s.record(s.number()), { a: 1, b: 'x' })).toBe(1)
  expect(issues(s.literal('x'), 'y')).toBe(1)
  expect(issues(s.null(), null)).toBe(0)
  expect(issues(s.union([s.string(), s.null()]), 1)).toBe(1)
  expect(s.object({ a: s.string() }).strict().parse({ a: 'x' })).toEqual({ a: 'x' })
  expect(() => s.object({ a: s.string() }).strict().parse({ a: 'x', b: 1 })).toThrow()
})

test('a "__proto__" key in the input is an ordinary key, never the result\'s prototype', () => {
  const user = s.object({ name: s.string(), role: s.enum(['user', 'viewer']).optional() })
  // As a body arrives: JSON.parse makes "__proto__" an own property.
  const body = JSON.parse('{"name":"a","__proto__":{"role":"admin"}}')
  const out = user.parse(body) as Record<string, unknown>
  expect(out.role).toBeUndefined()
  expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
  // Kept as data where unknown keys are kept, as the Rust runtime does.
  expect(Object.hasOwn(out, '__proto__')).toBe(true)
  expect(() => user.strict().parse(body)).toThrow()
})

test('a field named `__proto__` is a field like any other in a schema', () => {
  const shape = { ['__proto__']: s.number().max(9), a: s.string().optional() }
  const open = s.object(shape)
  expect(Object.keys(Object(open.toJsonSchema().properties))).toEqual(['__proto__', 'a'])
  for (const schema of [open, open.strict()]) {
    const issues = (value: unknown) => validate(schema.toJsonSchema(), value, '', false).issues
    expect(issues(JSON.parse('{"__proto__":"text"}'))).toHaveLength(1)
    expect(issues(JSON.parse('{"__proto__":10}'))).toHaveLength(1)
    expect(issues({})).toHaveLength(1)
    const right = JSON.parse('{"__proto__":9,"a":"x"}')
    expect(Object.entries(schema.parse(right))).toEqual([
      ['__proto__', 9],
      ['a', 'x'],
    ])
  }
  const filled = s.object({ ['__proto__']: s.number().default(3) }).parse({})
  expect(Object.entries(filled)).toEqual([['__proto__', 3]])
})
