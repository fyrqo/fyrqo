import { expect, test } from 'bun:test'
import { merge, totals } from './coverage-check.ts'

test('coverage is counted over all package files, weighted by size', () => {
  const lcov =
    'SF:packages/a/src/a.ts\nFNF:4\nFNH:4\nLF:100\nLH:95\nend_of_record\nSF:packages/b/src/b.ts\nFNF:1\nFNH:0\nLF:10\nLH:0\nend_of_record\n'
  expect(totals(lcov)).toEqual({ lines: 95 / 110, functions: 4 / 5 })
})

test('what tests build and import (a bundled Worker in a temp dir) is not counted', () => {
  const lcov =
    'SF:packages/a/src/a.ts\nFNF:4\nFNH:4\nLF:100\nLH:95\nend_of_record\nSF:../../../../tmp/fyrqo-cf-build-x/dist/cloudflare/worker/index.js\nFNF:500\nFNH:20\nLF:900\nLH:450\nend_of_record\n'
  expect(totals(lcov)).toEqual({ lines: 95 / 100, functions: 4 / 4 })
})

test('merged reports: a line is hit when any report hits it; functions hit are the most of any one', () => {
  const a =
    'TN:\nSF:packages/a/src/a.ts\nFNF:4\nFNH:3\nDA:1,1\nDA:2,0\nDA:3,0\nLF:3\nLH:1\nend_of_record\n'
  const b =
    'TN:\nSF:packages/a/src/a.ts\nFNF:4\nFNH:2\nDA:1,0\nDA:2,5\nDA:3,0\nLF:3\nLH:1\nend_of_record\nTN:\nSF:packages/b/src/b.ts\nFNF:1\nFNH:1\nDA:1,1\nLF:1\nLH:1\nend_of_record\n'
  const merged = merge([a, b])
  expect(merged).toContain(
    'SF:packages/a/src/a.ts\nFNF:4\nFNH:3\nDA:1,1\nDA:2,5\nDA:3,0\nLF:3\nLH:2\n',
  )
  expect(totals(merged)).toEqual({ lines: 3 / 4, functions: 4 / 5 })
  // One report merged alone is itself.
  expect(totals(merge([a]))).toEqual(totals(a))
})
