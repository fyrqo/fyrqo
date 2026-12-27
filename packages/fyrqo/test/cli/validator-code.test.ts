import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validatorCode } from '../../src/cli/validator-code.ts'
import { bindValidators, validate } from '../../src/openapi/validate.ts'
import { buildApp, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
afterAll(() => bindValidators(() => new Map()))
const schema = {
  type: 'object',
  required: ['count', 'constructor', 'key"quoted'],
  properties: {
    count: { type: ['integer', 'null'], minimum: 1, maximum: 30 },
    flag: { type: 'boolean', default: true },
    constructor: { type: 'string', minLength: 2, maxLength: 4, pattern: '^a' },
    'key"quoted': { enum: ['red', 'blue'] },
    list: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: {
        anyOf: [{ type: 'number', exclusiveMinimum: -3, exclusiveMaximum: 3 }, { const: true }],
      },
    },
    email: { type: 'string', format: 'email' },
    nested: { type: 'object', additionalProperties: { type: 'integer' } },
    extra: { type: 'string', default: '");throw Error("injected"); //' },
    // One value of a list, from a branch where another has it as a single one.
    ids: { type: 'array', items: { type: 'integer' } },
  },
  additionalProperties: false,
}
test('compiled functions match interpreter values and ordered diagnostics with defaults, coercion and unknown keys', async () => {
  const root = create({})
  const code = validatorCode({ a: { body: schema }, b: { query: schema } }, 'js')
  const file = join(root, 'verify.js')
  const source = join(import.meta.dir, '../../src/openapi/validate.ts')
  writeFileSync(
    file,
    `import * as app from ${JSON.stringify(source)}\nexport let linked=false\nconst bind=app.bindValidators\nconst register={bindValidators(factory){bind(h=>{const table=factory(h);for(const [key,fn] of table)table.set(key,(...args)=>{linked=true;return fn(...args)});return table})}}\n${code.replace('app.bindValidators', 'register.bindValidators')}\nexport const run=app.validate`,
  )
  const cases = [
    {
      count: '12',
      constructor: 'abc',
      'key"quoted': 'red',
      list: [1, true, '2'],
      nested: { x: '9' },
    },
    {
      count: '0',
      constructor: 'x',
      list: [-3, 3, false, null],
      email: 'invalid',
      nested: { x: 'no' },
    },
    { count: '9007199254740993', constructor: 'abc', list: Array(500).fill(false) },
    { count: '', constructor: 'abcd😀', list: [], flag: 'false', email: 'a@b.example' },
    { count: '1', constructor: 'abc', ids: '7', list: 'true' },
    JSON.parse('{"__proto__":{"admin":true},"count":"31","key\\"quoted":"other"}'),
    null,
    {},
    [],
    123,
  ]
  const expected = cases.map((v) => validate(schema, v, '/body', true))
  const generated: { run: typeof validate; linked: boolean } = await import(file)
  expect(cases.map((v) => generated.run(schema, v, '/body', true))).toEqual(expected)
  expect(generated.linked).toBe(true)
  expect(code).not.toMatch(/eval\(|new Function/)
  const rust = validatorCode({ a: { body: schema }, b: { query: schema } }, 'rust')
  expect(rust).toContain('pub(super) const RULES')
  expect(rust.match(/fn v0\(/g)).toHaveLength(1)
  expect(rust).toMatch(/\("ids",false,None,\|x,p,e,t\|v\d+\(&h::listed\(x,t\),p,e,t\)\)/)
})

test('a constant with a field `__proto__` is compared as JSON has it, compiled and interpreted', async () => {
  const constant = JSON.parse('{"__proto__":[0],"a":1}')
  const one = { const: constant }
  const some = { type: 'array', items: { enum: ['x', constant] } }
  const code = validatorCode({ a: { body: one }, b: { body: some } }, 'js')
  const file = join(create({}), 'constant.js')
  writeFileSync(file, `export const bind = (app) => {${code}}`)
  const { bind }: { bind: (app: { bindValidators: typeof bindValidators }) => void } = await import(
    file
  )
  const answers = () =>
    ['{"a":1}', '{"__proto__":[1],"a":1}', '{"__proto__":[0],"a":1}'].map((text) => [
      validate(one, JSON.parse(text), '', false).issues.length,
      validate(some, [JSON.parse(text)], '', false).issues.length,
    ])
  const expected = [
    [1, 1],
    [1, 1],
    [0, 0],
  ]
  bindValidators(() => new Map())
  expect(answers()).toEqual(expected)
  bind({ bindValidators })
  expect(answers()).toEqual(expected)
  // Any other constant stands in the code as it did.
  expect(validatorCode({ a: { body: { const: { a: 1 } } } }, 'js')).toContain('![{"a":1}].some(')
})

test('a branch of a union is read up to its first issue, compiled and interpreted', async () => {
  const root = create({})
  const list = (type: string) => ({ type: 'array', items: { type } })
  const union = {
    type: 'object',
    properties: { ids: { anyOf: [list('integer'), list('string')] } },
  }
  const file = join(root, 'branches.js')
  const source = join(import.meta.dir, '../../src/openapi/validate.ts')
  const code = validatorCode({ a: { body: union } }, 'js')
  writeFileSync(
    file,
    `import * as app from ${JSON.stringify(source)}\n${code}\nexport const table=app`,
  )
  const read = () => {
    let reads = 0
    const ids = new Proxy(Array(50).fill('x'), {
      get: (target, key) => {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++
        return Reflect.get(target, key)
      },
    })
    expect(validate(union, { ids }).issues).toEqual([])
    return reads
  }
  bindValidators(() => new Map())
  expect(read()).toBe(51)
  expect(code).toContain('bindValidators')
  await import(file)
  expect(read()).toBe(51)
})

/** The printed checks of `schemas`, bound, and how many were called. */
async function printed(schemas: Record<string, unknown>[]) {
  const operations = Object.fromEntries(schemas.map((body, i) => [i, { body }]))
  const code = validatorCode(operations, 'js')
  const file = join(create({}), 'printed.js')
  writeFileSync(file, `export const bind = (app) => {${code}}`)
  const { bind }: { bind: (app: { bindValidators: typeof bindValidators }) => void } = await import(
    file
  )
  const calls = { count: 0 }
  bind({
    bindValidators: (factory) =>
      bindValidators((h) => {
        const counted = [...factory(h)].map(([key, check]): [string, typeof check] => [
          key,
          (...args) => {
            calls.count++
            return check(...args)
          },
        ])
        return new Map(counted)
      }),
  })
  return { calls, code, rust: validatorCode(operations, 'rust') }
}

test('`$ref`, `allOf`, `oneOf`, `not` and boolean schemas are printed, and say what the interpreter says', async () => {
  const address = { type: 'object', required: ['city'], properties: { city: { minLength: 1 } } }
  const kind = (name: string) => ({
    type: 'object',
    required: ['kind'],
    properties: { kind: { const: name }, id: { type: 'integer' } },
    additionalProperties: false,
  })
  const shapes: Record<string, unknown>[] = [
    {
      type: 'object',
      properties: { to: { $ref: '#/$defs/a' }, from: { $ref: '#/$defs/a' }, no: false, any: true },
      $defs: { a: address },
    },
    { type: 'array', items: { oneOf: [kind('text'), kind('image')] } },
    // What one part makes of the value goes to the next: `n` is a number and `on` has its default there.
    {
      allOf: [
        { properties: { n: { type: 'integer' } } },
        { properties: { n: { minimum: 3 }, on: { default: true } } },
      ],
      required: ['name', 'n'],
      not: { required: ['secret'] },
    },
    { oneOf: [{ type: 'number' }, { minimum: 3 }], maximum: 9 },
    {
      anyOf: [{ type: 'number' }, { type: 'null' }],
      type: ['integer', 'null'],
      enum: [1, 2.5, null],
    },
    {
      $ref: '#/$defs/ids',
      maxItems: 2,
      $defs: { ids: { type: 'array', items: { type: 'integer' } } },
    },
  ]
  const values = [
    { to: { city: 'a' }, from: { city: '' }, any: [1] },
    { to: {}, from: 1, no: 1 },
    [{ kind: 'text', id: '7' }, { kind: 'image', id: 'x' }, { kind: 'other' }],
    { n: '4', name: 'a' },
    { n: '2', secret: 1 },
    ...['1', '2.5', 1, 2, 5, 12, null, '', ['1', 2], ['x', 1, 2], true],
  ]
  const answers = () =>
    shapes.map((shape) => values.map((v) => validate({ ...shape }, v, '/body', true)))
  bindValidators(() => new Map())
  const expected = answers()
  const { calls, rust } = await printed(shapes)
  expect(answers()).toEqual(expected)
  expect(calls.count).toBe(shapes.length * values.length)
  expect(rust.match(/\bv\d+\),/g)?.length).toBeGreaterThanOrEqual(shapes.length)
})

test('in Rust a constant text is compared as a text, any other as JSON', () => {
  const code = (body: Record<string, unknown>) => validatorCode({ a: { body } }, 'rust')
  expect(code({ const: 'a"b' })).toContain('!h::word(&["a\\"b"],&v)')
  expect(code({ enum: ['a', 'b'] })).toContain('!h::word(&["a","b"],&v)')
  expect(code({ enum: ['a', null] })).toContain('!h::choice(')
  // Half an emoji is no text in Rust.
  expect(code({ const: '\ud83c' })).toContain('!h::choice(')
})

test('parts that say the same are one function, whatever they are named', async () => {
  const text = { type: 'string', minLength: 2 }
  const { code, rust } = await printed([
    {
      properties: { a: { $ref: '#/$defs/A' }, b: { $ref: '#/$defs/B' } },
      $defs: { A: text, B: text },
    },
    { properties: { a: { $ref: '#/$defs/C' }, b: { $ref: '#/$defs/C' } }, $defs: { C: text } },
  ])
  // The text, the `$ref` to it, and the object.
  expect(code.match(/function v\d+\(/g)).toHaveLength(3)
  expect(rust.match(/fn v\d+\(/g)).toHaveLength(3)
})

test('a schema that contains itself, or multiplies the checks of a value, stays with the interpreter', () => {
  /** Each level leads to the next in two ways. */
  const levels = (count: number) => ({
    $ref: '#/$defs/0',
    $defs: Object.fromEntries(
      Array.from({ length: count + 1 }, (_, i) => {
        const items = { $ref: `#/$defs/${i + 1}` }
        const both = { anyOf: [{ items, maxItems: 1 }, { items }] }
        return [i, i === count ? { type: 'string' } : both]
      }),
    ),
  })
  const code = (body: Record<string, unknown>) => validatorCode({ a: { body } }, 'rust')
  expect(code({ type: 'array', items: { $ref: '#' } })).toBe('')
  expect(code({ properties: { a: { allOf: [{ $ref: '#' }] } } })).toBe('')
  expect(code(levels(2))).not.toBe('')
  expect(code(levels(12))).toBe('')
})

test('production route validation is compiled even with private API docs and portability off', async () => {
  const root = create({
    'fyrqo.config.ts': 'export default {portable:false}',
    'src/routes/+server.ts': `import {route,s} from 'fyrqo/openapi'
   export const POST=route({body:s.object({n:s.number().min(1)})},(_,input)=>Response.json(input.body))`,
  })
  const { serverEntry } = await buildApp(root)
  expect(readFileSync(serverEntry, 'utf8')).toContain('app.bindValidators(')
  const app: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  const post = (n: number) =>
    app.handler(
      new Request('https://test/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ n }),
      }),
    )
  expect((await post(0)).status).toBe(400)
  expect(await (await post(1)).json()).toEqual({ n: 1 })
  const plain = await buildApp(
    create({ 'src/routes/+page.tsx': 'export default function Home(){return <p>ok</p>}' }),
  )
  expect(readFileSync(plain.serverEntry, 'utf8')).not.toContain('bindValidators')
})
