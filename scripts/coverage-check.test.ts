import { expect, test } from 'bun:test'
import { totals } from './coverage-check.ts'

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
