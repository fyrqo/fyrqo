/** `setField`: names that an object already has from `Object.prototype` are fields like any other. */
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { setField } from '../../src/config/field.ts'

const NAMES = ['__proto__', 'constructor', 'toString', 'a']

test('a field has the name that the data gives it, and the prototype stays', () => {
  const into: Record<string, unknown> = {}
  for (const name of NAMES) {
    setField(into, name, 1)
    setField(into, name, { of: name })
  }
  expect(Object.entries(into)).toEqual(NAMES.map((name) => [name, { of: name }]))
  expect(Object.getPrototypeOf(into)).toBe(Object.prototype)
  for (const field of Object.values(Object.getOwnPropertyDescriptors(into)))
    expect(field).toMatchObject({ enumerable: true, writable: true, configurable: true })
})

// In a process of its own: nothing thaws the prototype again.
test('an app may freeze Object.prototype', () => {
  const src = (file: string) => JSON.stringify(join(import.meta.dir, '../../src', file))
  const code = `
import { deserialize, serialize } from ${src('config/serial.ts')}
import { fields, formField } from ${src('openapi/fields.ts')}
import { formState } from ${src('openapi/form.ts')}
import { validate } from ${src('openapi/validate.ts')}
import { createMatcher } from ${src('router/match.ts')}
Object.freeze(Object.prototype)
const text = '{"toString":"1","constructor":"x","__proto__":"y","a":"2"}'
const body = JSON.parse(text)
const form = {}
for (const [name, value] of Object.entries(body)) formField(form, fields({}), name, value)
const pattern = '/[toString]/[constructor]/[__proto__]/[a]'
const said = [
  validate({ type: 'object', properties: {} }, body, '', false).value,
  validate({ type: 'object', properties: { toString: { type: 'string' } } }, body, '', false).value,
  form,
  formState(body, []).values,
  deserialize(serialize(body)),
  createMatcher([{ id: pattern, pattern, layouts: [] }])('/1/x/y/2')?.params,
]
for (const value of said) console.log(JSON.stringify(value) === text)`
  const ran = Bun.spawnSync([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe' })
  expect(ran.stderr.toString()).toBe('')
  expect(ran.stdout.toString()).toBe('true\n'.repeat(6))
})
