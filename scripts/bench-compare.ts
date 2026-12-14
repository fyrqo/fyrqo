/**
 * Compares this checkout's runtime with another's (RFC 0017), on the same machine in the same run: the ratio of the
 * two holds from one machine to another where milliseconds do not.
 *
 *   bun scripts/bench-compare.ts [--base main] [--rounds 5]
 *
 * The base is checked out under `.bench/base` (inside the repo, so its imports find this checkout's packages), and
 * this checkout's benchmarks run against both runtimes in turn, round by round, so a busy moment falls on both. A
 * case more than `FAIL` slower fails, and one more than `REPORT` slower or faster is reported. In CI, the table goes
 * to the job's summary.
 */
import { appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Slower than this, as a fraction of the base's time, fails. */
export const FAIL = 0.15
/** Slower or faster than this is reported; smaller differences are noise. */
export const REPORT = 0.05

export type Verdict = 'fails' | 'slower' | 'faster' | 'same' | 'new' | 'missing'

export interface Row {
  name: string
  /** Median milliseconds over the rounds; `undefined` where that runtime could not run the case. */
  head: number | undefined
  base: number | undefined
  ratio: number | undefined
  verdict: Verdict
}

const median = (values: readonly number[]): number | undefined => {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Each case's verdict from its timings in every round. A case only the head runs is new; one the base runs and the
 * head does not is missing, and fails as a slower one does: a benchmark that stopped running hides a regression.
 */
export function compare(
  head: Record<string, readonly number[]>,
  base: Record<string, readonly number[]>,
): Row[] {
  const names = [...new Set([...Object.keys(head), ...Object.keys(base)])]
  return names.map((name) => {
    const h = median(head[name] ?? [])
    const b = median(base[name] ?? [])
    if (h === undefined) return { name, head: h, base: b, ratio: undefined, verdict: 'missing' }
    if (b === undefined || b === 0)
      return { name, head: h, base: b, ratio: undefined, verdict: 'new' }
    const ratio = h / b
    const verdict: Verdict =
      ratio > 1 + FAIL
        ? 'fails'
        : ratio > 1 + REPORT
          ? 'slower'
          : ratio < 1 - REPORT
            ? 'faster'
            : 'same'
    return { name, head: h, base: b, ratio, verdict }
  })
}

/** Whether the comparison fails: a case slower than `FAIL`, or one that no longer runs. */
export const failed = (rows: readonly Row[]): boolean =>
  rows.some((r) => r.verdict === 'fails' || r.verdict === 'missing')

/** The rows as a Markdown table. */
export function table(rows: readonly Row[], base: string): string {
  const ms = (v: number | undefined): string => (v === undefined ? '–' : v.toFixed(3))
  const lines = [
    `| Case | ${base} (ms) | this (ms) | Ratio | |`,
    '| --- | ---: | ---: | ---: | --- |',
    ...rows.map(
      (r) =>
        `| ${r.name} | ${ms(r.base)} | ${ms(r.head)} | ${r.ratio === undefined ? '–' : r.ratio.toFixed(2)} | ${r.verdict} |`,
    ),
  ]
  return lines.join('\n')
}

/** Runs a benchmark against the runtime in `src`, and gives its milliseconds per case. */
async function run(bench: string, src: string): Promise<Record<string, number>> {
  const proc = Bun.spawn(['bun', bench, '--json', '--src', src], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const out = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) throw new Error(`${bench} --src ${src} failed`)
  const parsed: unknown = JSON.parse(out)
  const results: Record<string, number> = {}
  if (parsed && typeof parsed === 'object')
    for (const [name, ms] of Object.entries(parsed)) if (typeof ms === 'number') results[name] = ms
  return results
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const option = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const ref = option('base') ?? 'main'
  const rounds = Number(option('rounds') ?? 5)
  const root = resolve(import.meta.dir, '..')
  const dir = join(root, '.bench', 'base')
  const git = (...args: string[]): void => {
    const r = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'inherit', stderr: 'inherit' })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`)
  }
  if (existsSync(dir)) git('worktree', 'remove', '--force', dir)
  git('worktree', 'add', '--detach', dir, ref)
  try {
    const bench = join(root, 'benchmarks', 'reactivity.ts')
    const head: Record<string, number[]> = {}
    const base: Record<string, number[]> = {}
    const add = (into: Record<string, number[]>, results: Record<string, number>): void => {
      for (const [name, ms] of Object.entries(results)) {
        const times = into[name] ?? []
        times.push(ms)
        into[name] = times
      }
    }
    for (let i = 0; i < rounds; i++) {
      add(head, await run(bench, join(root, 'packages', 'fyrqo', 'src')))
      add(base, await run(bench, join(dir, 'packages', 'fyrqo', 'src')))
      console.error(`round ${i + 1} of ${rounds}`)
    }
    const rows = compare(head, base)
    const out = `### Reactivity against \`${ref}\`\n\n${table(rows, ref)}\n\nFails over ${FAIL * 100}% slower; reported over ${REPORT * 100}%.\n`
    console.log(out)
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, out)
    if (failed(rows)) process.exitCode = 1
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}
