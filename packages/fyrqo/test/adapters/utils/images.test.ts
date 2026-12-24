import { expect, test } from 'bun:test'
import { remotePattern, remoteRegex } from '../../../src/adapters/utils/index.ts'

/**
 * Whether Vercel, by the parts of the parsed address, and Netlify, by the whole of it, take a picture from there. A
 * part that a pattern leaves out can be anything on Vercel.
 */
function allowed(pattern: string, address: string): boolean[] {
  const { protocol, hostname, port, pathname }: Partial<ReturnType<typeof remotePattern>> =
    remotePattern(pattern)
  const url = new URL(address)
  const has = (expression: string | undefined, part: string): boolean =>
    expression === undefined || new RegExp(expression).test(part)
  return [
    `${protocol}:` === url.protocol &&
      has(hostname, url.hostname) &&
      (port === undefined || port === url.port) &&
      has(pathname, url.pathname),
    new RegExp(remoteRegex(pattern)).test(url.href),
  ]
}

test.each([
  ['https://cms.example.com/uploads/**', 'https://cms.example.com/uploads/2026/a.jpg?w=1', true],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com.x.dev/uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com./uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com/uploads/../a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cmsXexample.com/uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com/private/a.jpg?/uploads/', false],
  ['https://cms.example.com/uploads/**', 'http://cms.example.com/uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com:8443/uploads/a.jpg', false],
  ['https://*.example.com/**', 'https://eu.img.example.com/a.jpg', true],
  ['https://*.example.com/**', 'https://x.dev/a.example.com/x.png', false],
  ['https://*.example.com/**', 'https://x.dev?a.example.com/x.png', false],
  ['https://x.dev/*.jpg', 'https://x.dev/a.jpg', true],
  ['https://x.dev/*.jpg', 'https://x.dev/a/b.jpg', false],
  ['https://x.dev/*.jpg', 'https://x.dev/secret?a.jpg', false],
  ['http://localhost:9000/media/*/**', 'http://localhost:9000/media/a/b/c.png', true],
  // The port that the protocol has anyway, capitals in a host, and letters in a path.
  ['https://CMS.example.com:443/**', 'https://cms.example.com/a.jpg', true],
  ['http://x.dev:80/a b/**', 'http://X.dev/a b/c.jpg', true],
  ['https://x.dev/größe/*', 'https://x.dev/größe/ä.jpg', true],
  ['https://x.dev/gr%c3%b6%c3%9fe/*', 'https://x.dev/größe/a.jpg', true],
  // The path may be left out.
  ['https://x.dev', 'https://x.dev/any/thing.png', true],
])('images.remote %s and %s: %p', (pattern, address, expected) => {
  expect(allowed(pattern, address)).toEqual([expected, expected])
})

test('images.remote takes http(s) addresses only', () => {
  expect(() => remotePattern('cms.example.com/*')).toThrow('images.remote')
  expect(() => remoteRegex('cms.example.com/*')).toThrow('images.remote')
})
