import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendHistory,
  flaky,
  type HistoryEntry,
  readHistory,
  regressions,
} from './preflight-history.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-history-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const run = (o: Partial<HistoryEntry>): HistoryEntry => ({
  unit: 'unit-test-server',
  hash: 'h1',
  result: 'pass',
  seconds: 10,
  peakMb: 200,
  date: '2026-12-14 10:00',
  machine: 'm',
  ...o,
})

describe('preflight history (RFC 0029)', () => {
  test('a unit much slower or heavier than its recent passes on this machine is reported', () => {
    const past = [run({}), run({ seconds: 12 }), run({ seconds: 11, peakMb: 210 })]
    expect(regressions(past, [run({ seconds: 11 })])).toEqual([])
    expect(regressions(past, [run({ seconds: 30, peakMb: 400 })])).toEqual([
      'unit-test-server: 30s, usually 11s; 400 MB at peak, usually 200 MB',
    ])
    // Small units: 1.5× of 1 second is noise, not a finding.
    const quick = [run({ seconds: 1 }), run({ seconds: 1 }), run({ seconds: 1 })]
    expect(regressions(quick, [run({ seconds: 3 })])).toEqual([])
    // Another machine, too few runs, or a failed run: nothing to compare.
    expect(regressions(past, [run({ seconds: 30, machine: 'other' })])).toEqual([])
    expect(regressions(past.slice(0, 2), [run({ seconds: 30 })])).toEqual([])
    expect(regressions(past, [run({ seconds: 30, result: 'fail' })])).toEqual([])
  })

  test('a unit that passed and failed on the same inputs is flaky; a fix (new inputs) is not', () => {
    const history = [
      run({ unit: 'e2e:navigation', hash: 'a' }),
      run({ unit: 'e2e:navigation', hash: 'a', result: 'fail' }),
      run({ unit: 'e2e:navigation', hash: 'a' }),
      run({ unit: 'cargo-test', hash: 'x', result: 'fail' }),
      run({ unit: 'cargo-test', hash: 'y' }),
    ]
    expect(flaky(history)).toEqual(['e2e:navigation: 1 of 3 runs failed on the same inputs'])
  })

  test('the history file is appended to, read back, and kept to its size', () => {
    const file = join(dir, 'history.jsonl')
    writeFileSync(file, 'not json\n')
    appendHistory(file, [run({}), run({ unit: 'lint' })])
    expect(readHistory(file).map((e) => e.unit)).toEqual(['unit-test-server', 'lint'])
    appendHistory(
      file,
      Array.from({ length: 5100 }, (_, i) => run({ unit: `u${i}` })),
    )
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines.length).toBe(5000)
    expect(readHistory(file).at(-1)?.unit).toBe('u5099')
  })
})
