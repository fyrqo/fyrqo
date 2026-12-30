/** The fast way to a body in Duoryn: which schemas have it, what it asks, and which endpoints have a timer. */
import { expect, test } from 'bun:test'
import { serverMain } from '../../src/cli/duo-server.ts'
import { type EndpointInput, NO_HOOKS } from '../../src/compiler/duoryn/server-text.ts'
import { listOf, maybe, NUMBER, TEXT, type Type } from '../../src/compiler/targets/types.ts'
import { DUORYN_SHORT_BODY } from '../../src/config/defaults/duoryn.ts'

const record = (fields: Record<string, Type>): Type => ({
  is: 'record',
  name: undefined,
  fields: new Map(Object.entries(fields)),
})
const named = (type: Type): string => (type.is === 'list' ? `List<${named(type.of)}>` : type.is)

/** The generated main of a server with one endpoint, whose body has this schema and type. */
function main(body: Record<string, unknown>, type: Type, does = 'return Ok(emptyAnswer(204))') {
  const input: EndpointInput = { part: 'body', taker: 'take_0', type, named }
  const code = `fn f_POST(_ctx: Asked, _body: record) -> Result<Answer> uses @needs@ { ${does} }`
  return serverMain(
    {
      code,
      modules: [],
      given: [],
      hooks: NO_HOOKS,
      endpoints: [{ file: 'a.ts', method: 'POST', name: 'f_POST', inputs: [input] }],
    },
    {
      patterns: ['/a'],
      routes: [{ pattern: '/a', file: 'a.ts' }],
      operations: { 'POST /a': { body } },
      duo: { modules: 0, code: [], needs: [] },
      bodyLimit: 1000,
      timeout: 5000,
      workers: 4,
      waiting: undefined,
      files: false,
      paged: false,
      ahead: false,
      slashes: 'never',
      behind: { name: 'it', start: '', lanes: true },
    },
  )
}

const text = { type: 'string' }
const object = (a: unknown, more = {}) => ({
  type: 'object',
  properties: { a },
  required: ['a'],
  ...more,
})
const ALWAYS = '\n    timeLimit(5000)\n'
const LARGE = `if request.body.len > ${DUORYN_SHORT_BODY} { timeLimit(5000) }`

test('a body with a simple schema is read in one go, and what that refuses goes the long way', () => {
  const code = main(
    object({ type: 'array', maxItems: 9, items: object({ type: 'integer', minimum: 1 }) }),
    record({ a: listOf(record({ a: NUMBER })) }),
  )
  expect(code).toContain('match fromJson<record>(_text)')
  expect(code).toContain('_v.f_a.len <= 9 && _v.f_a.all(_i => fits_0(_i))')
  expect(code).toContain(
    'floor(_i.f_a) == _i.f_a && abs(_i.f_a) <= 9007199254740991.0 && _i.f_a >= 1.0',
  )
  expect(code).toMatch(
    /let read = sure_\d\(request\.body\)\n {4}if read\.isNone\(\) \{ match bodyJson/,
  )
  expect(code).toContain('(match read { Some(value) { value } None { take_0(body.value) } })')
})

test('a field with a default is read in one go when it is there', () => {
  const code = main(object({ ...text, default: 'b' }, { required: [] }), record({ a: TEXT }))
  // Without the field `fromJson` gives an error, and the long way knows the default.
  expect(code).toContain('Ok(_v) { return Some(_v) } Err(_why) { return None }')
})

test('a missing field counts only in a body without `null`', () => {
  const code = main(object(text, { required: [] }), record({ a: maybe(TEXT, 'undefined') }))
  expect(code).toContain('let _none = _b.indexOf("null", 0) == _b.len')
  expect(code).toContain('None { _none }')
})

test('a schema that says more than a type and its limits has only the long way, and a timer', () => {
  const a = record({ a: TEXT })
  const others: [Record<string, unknown>, Type][] = [
    [object({ anyOf: [text, { ...text, minLength: 2 }] }), a],
    [object({ allOf: [text] }), a],
    [object({ ...text, not: { const: 'b' } }), a],
    [object({ $ref: '#/$defs/b' }, { $defs: { b: text } }), a],
    [object(text, { additionalProperties: false }), a],
    [object({ type: ['string', 'null'] }), record({ a: maybe(TEXT, 'null') })],
    // A type that says something else than the schema.
    [object(text), record({ a: NUMBER })],
    [object(text), record({ a: TEXT, b: maybe(TEXT, 'undefined') })],
  ]
  for (const [schema, type] of others) {
    const code = main(schema, type)
    expect(code, JSON.stringify(schema)).not.toContain('sure_')
    expect(code, JSON.stringify(schema)).toContain(ALWAYS)
  }
})

test('only a short body of an endpoint that is surely over soon has no timer', () => {
  const a = record({ a: TEXT })
  expect(main(object(text), a)).toContain(LARGE)
  expect(main(object(text), a)).not.toContain(ALWAYS)
  for (const does of ['while true { }', 'for i in _body.f_a { }', 'return unknown(_body)'])
    expect(main(object(text), a, does), does).toContain(ALWAYS)
})
