import { expect, test } from 'bun:test'
import shared from '../../../../crates/fyrqo/tests/fixtures/schema-rules.json'
import { route } from '../../src/openapi/route.ts'
import { checkRules, schemaRules } from '../../src/openapi/rules.ts'
import { validate } from '../../src/openapi/validate.ts'

test('a rule that is not checked is refused by name, one that takes nothing away is read over', () => {
  for (const [key, value] of shared.unsupported) {
    const message = `Unsupported JSON Schema keyword or value: ${key}`
    expect(() => validate({ [String(key)]: value }, { a: 1 })).toThrow(message)
  }
  for (const [key, value] of shared.idle)
    expect(validate({ [String(key)]: value }, { a: 1 }).issues).toEqual([])
})

test('a schema that comes back to itself for the same value is refused, wherever the way begins', () => {
  for (const schema of shared.endless)
    for (const value of ['x', { a: [{}] }])
      expect(() => validate(schema, value)).toThrow('A recursive schema must descend')
  // The way goes into a value: a tree, and two schemas that hold each other.
  const tree = { properties: { left: { $ref: '#' }, right: { $ref: '#' } } }
  const pair = {
    anyOf: [{ type: 'string' }, { items: { $ref: '#/$defs/B' } }],
    $defs: { B: { allOf: [{ $ref: '#' }, { minLength: 1 }] } },
  }
  for (const schema of [tree, pair]) expect(schemaRules(schema).endless).toBe(false)
})

test('the message says where the rule is, and every problem is found', () => {
  const schema = {
    type: 'object',
    properties: {
      'a/b': { type: 'array', items: { type: 'number', multipleOf: 5 } },
      pair: { anyOf: [{ prefixItems: [{ type: 'string' }] }, { type: 'null' }] },
      // The app's own word for its forms.
      name: { type: 'string', placeholder: 'Ada' },
    },
  }
  expect(schemaRules(schema).problems.map((p) => [p.at, p.unknown === true])).toEqual([
    ['/properties/a~1b/items/multipleOf', false],
    ['/properties/pair/anyOf/0/prefixItems', false],
    ['/properties/name/placeholder', true],
  ])
  const at = 'multipleOf (at /properties/a~1b/items/multipleOf)'
  expect(() => checkRules(schema)).toThrow(at)
  expect(() => route({ body: schema }, () => new Response())).toThrow(at)
})
