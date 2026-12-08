import { expect, test } from 'bun:test'
import { totals } from './coverage-check.ts'

test('coverage is counted over all files, weighted by size', () => {
  const lcov =
    'SF:a.ts\nFNF:4\nFNH:4\nLF:100\nLH:95\nend_of_record\nSF:b.ts\nFNF:1\nFNH:0\nLF:10\nLH:0\nend_of_record\n'
  expect(totals(lcov)).toEqual({ lines: 95 / 110, functions: 4 / 5 })
})
