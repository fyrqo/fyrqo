import { expect, test } from 'bun:test'
import { differences, looseModes } from './reproducible.ts'

test('two builds differ by the files whose bytes differ, or that one build alone wrote', () => {
  const a = new Map([
    ['fyrqo-1.0.0.tgz', 'aa'],
    ['fyrqo-1.0.0.cdx.json', 'bb'],
    ['old.tgz', 'cc'],
  ])
  const b = new Map([
    ['fyrqo-1.0.0.tgz', 'aa'],
    ['fyrqo-1.0.0.cdx.json', 'bx'],
    ['new.tgz', 'dd'],
  ])
  expect(differences(a, b)).toEqual([
    'fyrqo-1.0.0.cdx.json: bb ≠ bx',
    'new.tgz: only in the second build',
    'old.tgz: only in the first build',
  ])
  expect(differences(a, new Map(a))).toEqual([])
})

test('modes a umask of 002 leaves (group- or world-writable) are found in a tar listing', () => {
  const listing = [
    '-rw-r--r-- 0/0           12604 1985-10-26 13:45 package/package.json',
    '-rw-rw-r-- 0/0            1075 1985-10-26 13:45 package/LICENSE',
    '-rwxr-xrwx 0/0              10 1985-10-26 13:45 package/bin/x.ts',
    'drwxrwxr-x 0/0               0 1985-10-26 13:45 package/src/',
  ].join('\n')
  expect(looseModes(listing)).toEqual(['package/LICENSE', 'package/bin/x.ts'])
})
