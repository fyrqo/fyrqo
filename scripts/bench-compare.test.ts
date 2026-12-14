import { expect, test } from 'bun:test'
import { compare, FAIL, failed, REPORT, table } from './bench-compare.ts'

test('a case is judged by the ratio of its medians over the rounds', () => {
  const rows = compare(
    {
      same: [10, 10.2, 99],
      slower: [10 * (1 + REPORT) + 0.1, 10.6, 10.7],
      fails: [10 * (1 + FAIL) + 0.1, 12, 12],
      faster: [8, 8, 8],
    },
    { same: [10, 10, 10], slower: [10, 10, 10], fails: [10, 10, 10], faster: [10, 10, 10] },
  )
  // One slow round (99) does not move a median.
  expect(Object.fromEntries(rows.map((r) => [r.name, r.verdict]))).toEqual({
    same: 'same',
    slower: 'slower',
    fails: 'fails',
    faster: 'faster',
  })
  expect(failed(rows)).toBe(true)
  expect(failed(rows.filter((r) => r.verdict !== 'fails'))).toBe(false)
})

test('a case only the head runs is new; one it no longer runs fails', () => {
  const rows = compare({ added: [1] }, { removed: [1] })
  expect(rows.map((r) => [r.name, r.verdict])).toEqual([
    ['added', 'new'],
    ['removed', 'missing'],
  ])
  expect(failed(rows)).toBe(true)
  expect(failed(compare({ added: [1] }, {}))).toBe(false)
})

test('the table shows both times and the ratio', () => {
  const out = table(compare({ a: [11] }, { a: [10] }), 'main')
  expect(out).toContain('| Case | main (ms) | this (ms) | Ratio | |')
  expect(out).toContain('| a | 10.000 | 11.000 | 1.10 | slower |')
})
