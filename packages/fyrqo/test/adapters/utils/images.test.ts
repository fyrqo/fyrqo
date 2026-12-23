import { expect, test } from 'bun:test'
import { remotePattern, remoteRegex } from '../../../src/adapters/utils/index.ts'

/** Whether Vercel, by the parts of the address, and Netlify, by the whole of it, take a picture from there. */
function allowed(pattern: string, address: string): boolean[] {
  const { protocol, hostname, port = '', pathname } = remotePattern(pattern)
  const url = new URL(address)
  return [
    `${protocol}:` === url.protocol &&
      new RegExp(hostname).test(url.hostname) &&
      port === url.port &&
      new RegExp(pathname).test(url.pathname),
    new RegExp(remoteRegex(pattern)).test(address),
  ]
}

test.each([
  ['https://cms.example.com/uploads/**', 'https://cms.example.com/uploads/2026/a.jpg?w=1', true],
  [
    'https://cms.example.com/uploads/**',
    'https://cms.example.com.attacker.net/uploads/a.jpg',
    false,
  ],
  ['https://cms.example.com/uploads/**', 'https://cmsXexample.com/uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com/private/a.jpg?/uploads/', false],
  ['https://cms.example.com/uploads/**', 'http://cms.example.com/uploads/a.jpg', false],
  ['https://cms.example.com/uploads/**', 'https://cms.example.com:8443/uploads/a.jpg', false],
  ['https://*.example.com/**', 'https://eu.img.example.com/a.jpg', true],
  ['https://*.example.com/**', 'https://attacker.net?a.example.com/x.png', false],
  ['https://*.example.com/**', 'https://attacker.net/a.example.com/x.png', false],
  ['https://*.example.com/**', 'https://attacker.net\\.example.com/x.png', false],
  ['https://x.dev/*.jpg', 'https://x.dev/a.jpg', true],
  ['https://x.dev/*.jpg', 'https://x.dev/a/b.jpg', false],
  ['https://x.dev/*.jpg', 'https://x.dev/secret?a.jpg', false],
  ['http://localhost:9000/media/*/**', 'http://localhost:9000/media/a/b/c.png', true],
  // The path may be left out.
  ['https://x.dev', 'https://x.dev/any/thing.png', true],
])('images.remote %s and %s: %p', (pattern, address, expected) => {
  expect(allowed(pattern, address)).toEqual([expected, expected])
})

test('images.remote takes http(s) addresses only', () => {
  expect(() => remotePattern('cms.example.com/*')).toThrow('images.remote')
  expect(() => remoteRegex('cms.example.com/*')).toThrow('images.remote')
})
