import { expect, test } from 'bun:test'
import {
  capacityTable,
  compare,
  comparisonReport,
  confirmed,
  failed,
  REPORT,
  roundOrder,
  SUITES,
  table,
} from './bench-compare.ts'

const suite = { fail: 0.15 }

test('CI evidence retains confirmation rounds, exact checkouts, verdicts and only selected public metadata', () => {
  const data = {
    suite: 'capacity',
    candidate: 'a'.repeat(40),
    baseline: { ref: 'fyrqo@1.0.0', commit: 'b'.repeat(40) },
    rounds: 1,
    measured: 2,
    head: { 'api: ms per request': [3, 2], 'api: load 503': [10, 12] },
    base: { 'api: ms per request': [1, 1], 'api: load 503': [1, 1] },
    rustc: 'rustc test',
  }
  const ci = {
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '2',
    BENCH_HEAD_SHA: 'c'.repeat(40),
    BENCH_PR: '41',
    UNUSED: 'must never appear',
  }
  const report = comparisonReport(data, ci)
  expect(report.passed).toBe(false)
  expect(report.candidate).toBe(data.candidate)
  expect(report.baseline).toEqual(data.baseline)
  expect(report.samples).toEqual({ head: data.head, base: data.base })
  expect(report.order).toEqual([
    ['head', 'base'],
    ['base', 'head'],
  ])
  expect(report.rows.map((row) => row.verdict)).toEqual(['fails', 'worse'])
  expect(report.thresholds).toEqual({ fail: 0.15, report: REPORT, reportOnly: ['api: load 503'] })
  expect(report.ci).toMatchObject({
    run: '123',
    attempt: '2',
    pullRequest: '41',
    pullRequestHead: ci.BENCH_HEAD_SHA,
  })
  expect(report.tools).toMatchObject({ bun: Bun.version, rustc: data.rustc })
  expect(report.system.parallelism).toBeGreaterThan(0)
  expect(JSON.stringify(report)).not.toContain(ci.UNUSED)
  const local = comparisonReport({ ...data, head: data.base }, {})
  expect(local.ci).toBeUndefined()
  expect(local.passed).toBe(true)
  expect(() => comparisonReport({ ...data, suite: 'constructor' }, {})).toThrow(
    'Unknown benchmark suite',
  )
})

test('a measure is judged by the ratio of its medians over the rounds', () => {
  const rows = compare(
    {
      same: [10, 10.2, 99],
      worse: [10 * (1 + REPORT) + 0.1, 10.6, 10.7],
      fails: [11.6, 12, 12],
      better: [8, 8, 8],
    },
    { same: [10, 10, 10], worse: [10, 10, 10], fails: [10, 10, 10], better: [10, 10, 10] },
    suite,
  )
  // One slow round (99) does not move a median.
  expect(Object.fromEntries(rows.map((r) => [r.name, r.verdict]))).toEqual({
    same: 'same',
    worse: 'worse',
    fails: 'fails',
    better: 'better',
  })
  expect(failed(rows)).toBe(true)
  expect(failed(rows.filter((r) => r.verdict !== 'fails'))).toBe(false)
})

test('a failure counts when the confirming rounds show it too', () => {
  const base = [0.034, 0.032, 0.037, 0.034, 0.035, 0.034]
  const verdict = (head: number[], of = base) =>
    confirmed({ a: head }, { a: of }, { fail: 0.1 }, 3).map((r) => r.verdict)
  // Measured on a shared runner, for two builds with the same bytes.
  expect(verdict([0.039, 0.04, 0.043, 0.033, 0.033, 0.035])).toEqual(['worse'])
  expect(verdict([0.045, 0.045, 0.045, 0.033, 0.034, 0.036])).toEqual(['worse'])
  expect(verdict([0.039, 0.04, 0.043, 0.039, 0.04, 0.041])).toEqual(['fails'])
  expect(confirmed({}, { a: base }, { fail: 0.1 }, 3).map((r) => r.verdict)).toEqual(['missing'])
})

test('the median of an even number of rounds lies between the two in the middle', () => {
  const [row] = compare({ a: [1, 2, 4, 9] }, { a: [2, 2] }, suite)
  expect(row).toMatchObject({ head: 3, base: 2, ratio: 1.5 })
})

test('a measure only the head has is new; one it no longer has fails', () => {
  const rows = compare({ added: [1] }, { removed: [1] }, suite)
  expect(rows.map((r) => [r.name, r.verdict])).toEqual([
    ['added', 'new'],
    ['removed', 'missing'],
  ])
  expect(failed(rows)).toBe(true)
  expect(failed(compare({ added: [1] }, {}, suite))).toBe(false)
})

test('the server suite fails on throughput and memory, and only reports p99 and start-up', () => {
  const server = SUITES.server
  if (!server) throw new Error('no server suite')
  const rows = compare(
    { 'rust /news br: ms per request': [2], 'rust /news br: p99 ms': [9], 'rust: start ms': [9] },
    { 'rust /news br: ms per request': [1], 'rust /news br: p99 ms': [1], 'rust: start ms': [1] },
    server,
  )
  expect(rows.map((r) => r.verdict)).toEqual(['fails', 'worse', 'worse'])
})

test('the table shows both values and the ratio', () => {
  const out = table(compare({ a: [11] }, { a: [10] }, suite), 'main')
  expect(out).toContain('| Measure | main | this | Ratio | |')
  expect(out).toContain('| a | 10.000 | 11.000 | 1.10 | worse |')
})

test('the head and the base take turns running first, so an order effect falls on both', () => {
  const firsts = Array.from({ length: 10 }, (_, i) => roundOrder(i)[0])
  expect(firsts.filter((s) => s === 'head')).toHaveLength(5)
  expect(roundOrder(0)).toEqual(['head', 'base'])
  expect(roundOrder(1)).toEqual(['base', 'head'])
  // The confirming rounds go on alternating where the first ones stopped.
  expect(roundOrder(5)).toEqual(['base', 'head'])
})

test('capacity gates normal throughput and reports saturation separately against the last release', () => {
  const capacity = SUITES.capacity
  if (!capacity) throw new Error('missing suite')
  const rows = compare(
    {
      'rust auto json: ms per request': [0.125],
      'rust auto json: load ms per request': [0.33],
      'rust auto json: load 503': [101],
      'rust auto json: normal 503': [4],
    },
    {
      'rust auto json: ms per request': [0.1],
      'rust auto json: load ms per request': [0.2],
      'rust auto json: load 503': [5],
      'rust auto json: normal 503': [1],
    },
    capacity,
  )
  expect(rows.map((r) => r.verdict)).toEqual(['fails', 'worse', 'worse', 'worse'])
  const table = capacityTable(rows, 'release')
  expect(table).toContain('rust auto json | 10000 | 8000')
  expect(table).toContain('Normal 503s')
  expect(table).toContain('Load 503s')
  expect(table).toContain('| 4 |')
  expect(table).toContain('| 101 |')
  expect(capacity.command('base', false)).toContain('--no-build')
})
