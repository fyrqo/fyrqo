import { describe, expect, test } from 'bun:test'
import * as fc from 'fast-check'
import { pathnameOf, plainPath } from '../../src/config/address.ts'

const byUrl = (href: string): string | undefined =>
  URL.canParse(href) ? new URL(href).pathname : undefined

describe('the path of an address', () => {
  test('a plain one is read without `URL`', () => {
    expect(plainPath('http://localhost:3000/')).toBe('/')
    expect(plainPath('http://localhost:3000/users/42?page=2&next=/a/../b')).toBe('/users/42')
    expect(plainPath('https://example.com/a-b/c_d/~me/file.min.js')).toBe(
      '/a-b/c_d/~me/file.min.js',
    )
    expect(plainPath('https://example.com/docs/')).toBe('/docs/')
    // Another origin after it, a longer and a shorter one.
    expect(plainPath('https://example.com:8080/a')).toBe('/a')
    expect(plainPath('https://example.co/m/a')).toBe('/m/a')
  })
  test('what `URL` writes in another way, or refuses, is left to it', () => {
    for (const href of [
      'http://localhost/a/../b',
      'http://localhost/./a',
      'http://localhost/.env',
      'http://localhost//evil.example',
      'http://localhost/a%2Fb',
      'http://localhost/a b',
      'http://localhost/a\\b',
      'http://localhost/caf\u00e9',
      'http://localhost/a#b',
      'http://localhost?a=/b',
      'http://LOCALHOST/a',
      'http://localhost:80/a',
      'http://127.1/a',
      'http://user@localhost/a',
      'http://a, b/c',
      'http://a b/c',
      'http:///a',
      '/a',
      '',
    ])
      expect([href, plainPath(href)]).toEqual([href, undefined])
    expect(pathnameOf('http://localhost/a/../b')).toBe('/b')
    expect(() => pathnameOf('http://a b/c')).toThrow()
  })
  test('whatever the address is, it says what `URL` says', () => {
    const part = fc.constantFrom(
      ...['a', 'Z', '9', '-', '_', '~', '.', '..', '/', '//', '%', '%2e', '%41', '\\', ' ', '\t'],
      ...['\n', '?', '#', ':', '@', '&', '=', '+', '*', '(', '\u00e9', '\0', '|', '^', "'", '"'],
    )
    const origin = fc.constantFrom(
      ...['http://localhost', 'http://localhost:3000', 'https://a.example', 'http://A.example'],
      ...['http://a.example:80', 'http://[::1]:3000', 'http://0x7f.1', 'http://a..b', 'http://'],
    )
    fc.assert(
      fc.property(origin, fc.array(part, { maxLength: 8 }), (from, parts) => {
        const href = `${from}/${parts.join('')}`
        const plain = plainPath(href)
        if (plain !== undefined) expect(plain).toBe(byUrl(href) ?? 'no address')
      }),
      { numRuns: 5000 },
    )
  })
})
