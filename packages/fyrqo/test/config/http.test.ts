import { describe, expect, test } from 'bun:test'
import waits from '../../../../crates/fyrqo/tests/fixtures/retry-after.json'
import {
  isRequestId,
  noneMatch,
  parseCookies,
  readCookie,
  retryAfter,
  statusTitle,
  varyWith,
} from '../../src/config/http.ts'
import {
  base64url,
  escapeHtml,
  escapeMessage,
  sameSecret,
  toHex,
  unbase64url,
  unescapeMessage,
} from '../../src/config/text.ts'

// The same cases as `crates/fyrqo/src/http_rules.rs`'s tests: both runtimes read requests alike.
describe('http rules', () => {
  test('cookies: the first wins, quotes are dropped, bad encoding is kept raw', () => {
    const h = 'a=1; b="x%20y"; a=2; c=%E0%A4%A; bad name=1'
    expect(readCookie(h, 'a')).toBe('1')
    expect(readCookie(h, 'b')).toBe('x y')
    expect(readCookie(h, 'c')).toBe('%E0%A4%A')
    expect(readCookie(h, 'bad name')).toBeUndefined()
    expect(readCookie(null, 'a')).toBeUndefined()
    expect(readCookie('toString=1', 'constructor')).toBeUndefined()
    expect(parseCookies(h)).toEqual({ a: '1', b: 'x y', c: '%E0%A4%A' })
  })

  test('Vary, If-None-Match, request ids and titles', () => {
    expect(varyWith(null, 'Accept')).toBe('Accept')
    expect(varyWith('Origin', 'accept')).toBe('Origin, accept')
    expect(varyWith('origin, Accept', 'accept')).toBeNull()
    expect(varyWith('*', 'accept')).toBeNull()
    expect(noneMatch('W/"a", "b"', '"a"')).toBe(true)
    expect(noneMatch('*', 'W/"x"')).toBe(true)
    expect(noneMatch('"b"', 'W/"a"')).toBe(false)
    expect(noneMatch(null, '"a"')).toBe(false)
    expect(isRequestId('req_1.a:b-c')).toBe(true)
    expect(isRequestId('') || isRequestId('a b') || isRequestId('a'.repeat(129))).toBe(false)
    expect(statusTitle(422)).toBe('Unprocessable Content')
    expect(statusTitle(299)).toBe('Error')
  })

  test('Retry-After: the cases both runtimes pass (crates/fyrqo/tests/fixtures/retry-after.json)', () => {
    for (const c of waits.cases)
      expect([c.value, retryAfter(c.value, waits.now) ?? null]).toEqual([c.value, c.ms])
  })
})

describe('text', () => {
  test('escapeHtml finds each character wherever it stands, in short texts and in long ones', () => {
    const written = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
    for (const [mark, as] of Object.entries(written))
      for (const length of [0, 1, 39, 40, 41, 300])
        for (const at of new Set([0, length >> 1, length])) {
          const [before, after] = ['ü'.repeat(at), '=;%é?'.repeat(length).slice(0, length - at)]
          expect(escapeHtml(before + mark + after)).toBe(before + as + after)
          expect(escapeHtml(before + after)).toBe(before + after)
        }
  })

  test('escapeHtml escapes the five characters and leaves other text as it is', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    )
    const plain = 'nothing to escape'
    expect(escapeHtml(plain)).toBe(plain)
  })

  test('base64url round-trips large inputs and refuses what is not base64', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(70_000))
    const text = base64url(bytes)
    expect(text).not.toMatch(/[+/=]/)
    expect(unbase64url(text)).toEqual(bytes)
    expect(unbase64url('***')).toBeNull()
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff')
  })

  test('sameSecret compares whole strings of any length', () => {
    expect(sameSecret('token', 'token')).toBe(true)
    expect(sameSecret('token', 'tokem')).toBe(false)
    expect(sameSecret('tok', 'token')).toBe(false)
    expect(sameSecret('', '')).toBe(true)
    expect(sameSecret('', 'a')).toBe(false)
  })

  test('message escapes read back as the text', () => {
    const text = 'a {b} <c> \\ #'
    expect(escapeMessage(text)).toBe('a \\{b} \\<c> \\\\ #')
    expect(escapeMessage(text, true)).toBe('a \\{b} \\<c> \\\\ \\#')
    expect(unescapeMessage(escapeMessage(text, true))).toBe(text)
  })
})
