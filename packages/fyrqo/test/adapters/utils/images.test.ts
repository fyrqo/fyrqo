import { expect, test } from 'bun:test'
import { remotePattern, remoteRegex } from '../../../src/adapters/utils/index.ts'

test('remotePattern splits an images.remote pattern for Vercel', () => {
  expect(remotePattern('https://cms.example.com/uploads/**')).toEqual({
    protocol: 'https',
    hostname: 'cms.example.com',
    pathname: '/uploads/**',
  })
  expect(remotePattern('http://x.dev').pathname).toBe('/**')
  expect(() => remotePattern('cms.example.com/*')).toThrow('images.remote')
})

test('remoteRegex: * stays within a segment, ** matches anything, the rest is literal', () => {
  const re = new RegExp(remoteRegex('https://cms.example.com/up.loads/*/**'))
  expect(re.test('https://cms.example.com/up.loads/a/b/c.jpg')).toBe(true)
  expect(re.test('https://cms.example.com/upXloads/a/b.jpg')).toBe(false)
  expect(new RegExp(remoteRegex('https://x.dev/*.jpg')).test('https://x.dev/a/b.jpg')).toBe(false)
})
