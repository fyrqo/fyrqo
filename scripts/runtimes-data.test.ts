import { describe, expect, test } from 'bun:test'
import {
  type Comparison,
  KINDS,
  median,
  oldestAllowed,
  PASSING,
  parseComparison,
  preparesMinor,
  ROUTES,
  RUNTIMES,
  readComparison,
  releaseState,
  stale,
  summary,
} from './runtimes-data.ts'
import { comparison, round } from './runtimes-fixture.ts'

const changed = (change: (data: Comparison) => void): string => {
  const data = structuredClone(comparison)
  change(data)
  return JSON.stringify(data)
}

describe('the file with the results', () => {
  test('is read as it was written', () => {
    expect(parseComparison(JSON.stringify(comparison))).toEqual(comparison)
  })

  test('is refused with the place of the mistake', () => {
    const read = (change: (data: Comparison) => void) => () => parseComparison(changed(change))
    expect(read((d) => Object.assign(d, { schema: 1 }))).toThrow('/schema')
    expect(read((d) => Object.assign(d.results[1] ?? {}, { runtime: 'perl' }))).toThrow(
      '/results/1/runtime',
    )
    expect(read((d) => Object.assign(d.results[0]?.rounds[0] ?? {}, { rps: '9' }))).toThrow(
      '/results/0/rounds/0/rps',
    )
    expect(read((d) => Object.assign(d.fyrqo, { commit: 'main' }))).toThrow('/fyrqo/commit')
    expect(read((d) => Object.assign(d.machine, { host: 'lab' }))).toThrow('/machine')
    expect(read((d) => d.results.splice(0))).toThrow('/results')
  })

  test('has each runtime, route and kind once', () => {
    expect(() =>
      parseComparison(changed((d) => d.results.push(...structuredClone(d.results.slice(0, 1))))),
    ).toThrow('bun hello fyrqo is there twice')
  })
})

test('a summary is the median of the rounds, all errors, and how far the rounds are apart', () => {
  expect(median([3, 1, 2])).toBe(2)
  expect(median([4, 1, 2, 3])).toBe(2.5)
  const rounds = [
    round({ rps: 90, p99: 3 }),
    round({ rps: 100, p99: 1, errors: 2 }),
    round({ rps: 110, p99: 2, errors: 1 }),
  ]
  expect(summary({ rounds })).toMatchObject({ rps: 100, p99: 2, errors: 3, spread: 0.2 })
})

describe('results that are too old', () => {
  const minor = "---\n'fyrqo': minor\n---\n\nA new thing.\n"
  const patch = '---\n"fyrqo": patch\n---\n\nSays minor, and fixes something.\n'
  const other = "---\n'create-fyrqo': minor\n---\n\nA new question.\n"

  test('a changeset for a minor version of fyrqo prepares one', () => {
    expect(preparesMinor([patch, minor])).toBe(true)
    expect(preparesMinor(['---\n"fyrqo": major\n---\n'])).toBe(true)
    expect(preparesMinor([patch, other])).toBe(false)
  })

  test('the oldest allowed is the last minor released before the one that is prepared', () => {
    const versions = ['0.33.1', '0.33.0', '0.32.4', '0.31.0']
    expect(oldestAllowed(versions, [minor])).toBe('0.33.1')
    expect(oldestAllowed(versions, [patch])).toBe('0.32.4')
    expect(oldestAllowed(versions, [])).toBe('0.32.4')
    expect(oldestAllowed(['1.0.0', '0.40.2'], [])).toBe('0.40.2')
    expect(oldestAllowed(['0.1.0'], [])).toBe('0.1.0')
  })

  test('the version pull request asks for no more than main did before it', () => {
    const main = ['0.32.0', '0.31.0']
    expect(stale('0.32.0', main, [minor])).toBeUndefined()
    expect(stale('0.32.0', ['0.33.0', ...main], [])).toBeUndefined()
    // Released, and the next minor version begins: now it is time.
    expect(stale('0.32.0', ['0.33.0', ...main], [minor])).toContain('0.33 is released')
    // Never noticed until then: the version pull request after that one would fail as well.
    expect(stale('0.32.0', ['0.34.0', '0.33.0', ...main], [])).toContain('0.33 is released')
  })

  test('the message says what to run', () => {
    const message = stale('0.9.3', ['0.11.0', '0.10.0', '0.9.3'], [])
    expect(message).toContain('fyrqo 0.9.3')
    expect(message).toContain('bun run bench:runtimes')
    expect(message).toContain('bun run gen')
    expect(stale('0.10.0', ['0.11.0', '0.10.0', '0.9.3'], [])).toBeUndefined()
  })
})

describe('benchmarks/runtimes.json', () => {
  const data = readComparison()

  test('is not older than the last released minor version', () => {
    const { versions, changesets } = releaseState()
    expect(stale(data.fyrqo.version, versions, changesets)).toBeUndefined()
  })

  test('has every runtime at every route, beside its bare server, without an error', () => {
    const found = new Set(data.results.map((r) => `${r.route} ${r.runtime} ${r.kind}`))
    const all = ROUTES.flatMap((route) =>
      RUNTIMES.flatMap((runtime) => KINDS.map((kind) => `${route} ${runtime} ${kind}`)),
    )
    expect(all.filter((one) => !found.has(one))).toEqual([])
    expect(data.results.filter((result) => summary(result).errors > 0)).toEqual([])
    expect(data.results.filter((r) => r.rounds.length !== data.settings.rounds)).toEqual([])
  })

  test('has the servers that pass requests on beside further open connections', () => {
    expect(PASSING.filter((name) => !data.beside.some((one) => one.runtime === name))).toEqual([])
    expect(data.beside.filter((one) => summary(one).errors > 0)).toEqual([])
    expect(data.beside.filter((r) => r.rounds.length !== data.settings.rounds)).toEqual([])
  })
})
