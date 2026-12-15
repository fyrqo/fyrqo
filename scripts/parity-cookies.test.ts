import { expect, test } from 'bun:test'
import { sameCookieShapes } from './parity-cookies.ts'

const session = (age: number) =>
  `__Host-fyrqo-session=abc; Max-Age=${age}; Path=/; Secure; HttpOnly; SameSite=Lax`

test('values differ, names and attributes match: the same', () => {
  expect(sameCookieShapes(['a=1; Path=/'], ['a=2; Path=/'])).toBe(true)
})

test('a Max-Age one second apart is the same; two seconds is not', () => {
  expect(sameCookieShapes([session(86400)], [session(86399)])).toBe(true)
  expect(sameCookieShapes([session(86400)], [session(86398)])).toBe(false)
})

test('a different attribute, name, count or a missing Max-Age differs', () => {
  expect(sameCookieShapes(['a=1; Path=/'], ['a=1; Path=/x'])).toBe(false)
  expect(sameCookieShapes(['a=1'], ['b=1'])).toBe(false)
  expect(sameCookieShapes(['a=1'], ['a=1', 'b=1'])).toBe(false)
  expect(
    sameCookieShapes(
      [session(60)],
      ['__Host-fyrqo-session=abc; Path=/; Secure; HttpOnly; SameSite=Lax'],
    ),
  ).toBe(false)
})
