import { expect, spyOn, test } from 'bun:test'
import { DUORYN, newestOf, sumOf } from './duoryn-compiler.ts'
import { answerOf } from './registries.ts'

const sum = 'a'.repeat(64)

test('the pin is a version and a SHA-256', () => {
  expect(DUORYN.version).toMatch(/^\d+\.\d+\.\d+$/)
  expect(DUORYN.sha256).toMatch(/^[0-9a-f]{64}$/)
})

test('a checksum is the one of exactly this file', () => {
  const sums = `${'b'.repeat(64)}  x-portable.mjs.zip\n${sum}  x-portable.mjs\n`
  expect(sumOf(sums, 'x-portable.mjs')).toBe(sum)
  expect(sumOf(`${sum} *x-portable.mjs`, 'x-portable.mjs')).toBe(sum)
  expect(() => sumOf(sums, 'y.mjs')).toThrow('no checksum of y.mjs')
  expect(() => sumOf('abc  x.mjs', 'x.mjs')).toThrow('no checksum of x.mjs')
})

test('the newest release is the first that is public and has a version', () => {
  expect(
    newestOf([
      { tag_name: 'v2.0.0', draft: true },
      { tag_name: 'nightly', draft: false },
      { tag_name: 'v1.1.0', draft: false, prerelease: true },
      { tag_name: 'v1.0.0', draft: false },
    ]),
  ).toBe('1.1.0')
  expect(() => newestOf([])).toThrow('no release')
  expect(() => newestOf({ message: 'rate limit' })).toThrow('no release')
})

test('a download is asked for again when the network fails or breaks off', async () => {
  const broken = new ReadableStream({ start: (c) => c.error(new Error('connection reset')) })
  const asked = spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new TypeError('getaddrinfo ENOTFOUND github.com'))
    .mockResolvedValueOnce(new Response(broken))
    .mockResolvedValueOnce(new Response('compiler'))
  try {
    expect(await answerOf('https://example.com/x.mjs', {}, (r) => r.text())).toBe('compiler')
    expect(asked).toHaveBeenCalledTimes(3)
  } finally {
    asked.mockRestore()
  }
})
