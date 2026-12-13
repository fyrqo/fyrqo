import './setup.ts'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { TRUSTED_TYPES_KEY } from '#config/keys'
import { template } from '../../src/dom/runtime.ts'
import { trustedHTML } from '../../src/dom/trusted.ts'

const KEY = TRUSTED_TYPES_KEY
// Other test files' templates made a policy already, kept on the global as in a page: start from none.
const reset = (): void => {
  Reflect.deleteProperty(globalThis, KEY)
  Reflect.deleteProperty(globalThis, 'trustedTypes')
}
beforeEach(reset)
afterEach(reset)

/** A stand-in for the browser's `trustedTypes`: records the policies made and the HTML they passed. */
function fakeTrustedTypes() {
  const made: string[] = []
  const passed: string[] = []
  Reflect.set(globalThis, 'trustedTypes', {
    createPolicy(name: string, rules: { createHTML(s: string): string }) {
      if (made.includes(name)) throw new TypeError(`Policy ${name} exists`)
      made.push(name)
      return {
        createHTML: (s: string) => {
          passed.push(s)
          return rules.createHTML(s)
        },
      }
    },
  })
  return { made, passed }
}

test('one policy named fyrqo, made on first use and shared by every caller', () => {
  const tt = fakeTrustedTypes()
  expect(tt.made).toEqual([])
  trustedHTML('<p>a</p>')
  trustedHTML('<p>b</p>')
  expect(tt.made).toEqual(['fyrqo'])
  expect(tt.passed).toEqual(['<p>a</p>', '<p>b</p>'])
})

test('compiled templates go through it', () => {
  const tt = fakeTrustedTypes()
  const node = template('<b>hi</b>')()
  expect((node as Element).outerHTML).toBe('<b>hi</b>')
  expect(tt.passed).toEqual(['<b>hi</b>'])
})

test('without Trusted Types, the HTML as it is', () => {
  expect(trustedHTML('<i>x</i>')).toBe('<i>x</i>')
})
