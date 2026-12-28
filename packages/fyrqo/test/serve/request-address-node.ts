// Runs in real Node: the address of a request, which its host makes in a quicker way, is what `URL` would make of it.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

const { toRequest } = await import('../../src/serve/hosts/node.ts')

/** The address by the setters of `URL`, one part after the other. */
function byParts(host: string, target: string): string {
  const url = new URL(`http://${host}/`)
  let t = target.split('#')[0] ?? ''
  if (!t.startsWith('/')) t = URL.canParse(t) ? new URL(t).pathname + new URL(t).search : '/'
  const q = t.indexOf('?')
  url.pathname = q < 0 ? t : t.slice(0, q)
  url.search = q < 0 ? '' : t.slice(q)
  return url.href
}
function address(host: string, url: string): string | undefined {
  const [req, res] = [new EventEmitter(), new EventEmitter()]
  Object.assign(req, {
    method: 'GET',
    url,
    headers: { host },
    rawHeaders: ['host', host],
    socket: {},
  })
  return toRequest(req as never, res as never)?.request.url
}
const PARTS = [
  '/',
  '//',
  'a',
  'b.c',
  '.',
  '..',
  '%2e',
  '%41',
  '?',
  '#',
  '&',
  '=',
  ' ',
  '"',
  "'",
  '<',
  '\\',
  '@',
  ':',
  ';',
  '|',
  '{',
  '^',
  '`',
  '~',
  '\u00e9',
  '\u00ff',
  'evil.example',
  '*',
  '%',
  '%zz',
  '[',
  ']',
  '!',
  '$',
  '(',
  '\u0001',
  '\t',
  '+',
  ',',
]
let seed = 7
const pick = <T>(of: readonly T[]): T => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return of[Math.floor((seed / 2147483648) * of.length)] as T
}
const HOSTS = [
  'localhost',
  'a.test:80',
  'a.test:8080',
  'A.Test',
  '127.0.0.1:3000',
  '[::1]:3000',
  '127.1',
]
for (let i = 0; i < 150_000; i++) {
  const host = pick(HOSTS)
  const target = (i % 9 ? '/' : '') + Array.from({ length: i % 7 }, () => pick(PARTS)).join('')
  assert.equal(address(host, target), byParts(host, target), `${host} ${target}`)
}
for (const target of [
  '*',
  '',
  'http://evil.example/a?b',
  '//evil.example/a',
  '/a?',
  '/a?#b',
  '/a#b',
])
  assert.equal(address('a.test', target), byParts('a.test', target), target)
for (const host of ['a b', 'a/b', 'a@b', 'a,b', 'a:99999', '', 'a?b', 'a#b'])
  assert.equal(address(host, '/a'), undefined, host)
