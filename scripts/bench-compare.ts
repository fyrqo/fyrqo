/**
 * Compares this checkout's runtime with another's (RFC 0017), on the same machine in the same run: the ratio of the
 * two holds from one machine to another where milliseconds do not.
 *
 *   bun scripts/bench-compare.ts [--base main] [--suite reactivity|server] [--rounds 5]
 *
 * The base is checked out under `.bench/base` (inside the repo, so its imports find this checkout's packages), and
 * this checkout's benchmark runs against both in turn, round by round, so a busy moment falls on both. A failure is
 * confirmed over as many rounds again before it counts. Each suite says how much worse fails and what is only
 * reported. In CI, the table goes to the job's summary.
 *
 * - `reactivity`: `benchmarks/reactivity.ts` against each runtime. Fails over 15% slower.
 * - `server`: `scripts/bench.ts` builds examples/basic with each checkout (the base gets its own `bun install`) and
 *   loads its TS and Rust servers. Throughput and peak memory fail over 10% worse; p99 and start-up, noisier on a
 *   shared runner, are reported.
 */
import { appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Worse or better than this, as a fraction of the base, is reported; smaller differences are noise. */
export const REPORT = 0.05

export interface Suite {
  title: string
  /** Worse than this, as a fraction of the base, fails. */
  fail: number
  /** Measures that are reported however far they move: too noisy to fail on. */
  reportOnly?: (name: string) => boolean
  /** The command that measures the checkout at `root`; `first` is its first round (a build may be needed). */
  command: (root: string, first: boolean) => string[]
  /** Readies the base checkout before its first round. */
  prepare?: (root: string) => void
}

const here = resolve(import.meta.dir, '..')

export const SUITES: Record<string, Suite> = {
  reactivity: {
    title: 'Reactivity',
    fail: 0.15,
    command: (root) => [
      'bun',
      join(here, 'benchmarks', 'reactivity.ts'),
      '--json',
      '--src',
      join(root, 'packages', 'fyrqo', 'src'),
    ],
  },
  server: {
    title: 'Server (examples/basic)',
    fail: 0.1,
    reportOnly: (name) => name.endsWith('p99 ms') || name.endsWith('start ms'),
    command: (root, first) => [
      'bun',
      join(here, 'scripts', 'bench.ts'),
      '--root',
      root,
      '--json',
      '--seconds',
      '2',
      '--encoding',
      'br',
      ...(first ? [] : ['--no-build']),
    ],
    prepare: (root) => {
      const r = Bun.spawnSync(['bun', 'install', '--frozen-lockfile'], {
        cwd: root,
        stdout: 'ignore',
        stderr: 'inherit',
      })
      if (r.exitCode !== 0) throw new Error('bun install in the base failed')
    },
  },
}

export type Verdict = 'fails' | 'worse' | 'better' | 'same' | 'new' | 'missing'

export interface Row {
  name: string
  /** Median over the rounds (lower is better); `undefined` where that checkout could not measure it. */
  head: number | undefined
  base: number | undefined
  ratio: number | undefined
  verdict: Verdict
}

/**
 * Which checkout runs first in round `i`: they take turns. Always the head first put any order effect (a runner's
 * clock speeding up, caches the first run warms) on one side, and a measure failed 21% worse on two pull requests
 * that changed no code it runs.
 */
export function roundOrder(i: number): readonly ['head', 'base'] | readonly ['base', 'head'] {
  return i % 2 === 0 ? ['head', 'base'] : ['base', 'head']
}

const median = (values: readonly number[]): number | undefined => {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Each measure's verdict from its values in every round. One only the head has is new; one the base has and the
 * head does not is missing, and fails as a worse one does: a benchmark that stopped running hides a regression.
 */
export function compare(
  head: Record<string, readonly number[]>,
  base: Record<string, readonly number[]>,
  suite: Pick<Suite, 'fail' | 'reportOnly'>,
): Row[] {
  const names = [...new Set([...Object.keys(head), ...Object.keys(base)])]
  return names.map((name) => {
    const h = median(head[name] ?? [])
    const b = median(base[name] ?? [])
    if (h === undefined) return { name, head: h, base: b, ratio: undefined, verdict: 'missing' }
    if (b === undefined || b === 0)
      return { name, head: h, base: b, ratio: undefined, verdict: 'new' }
    const ratio = h / b
    const fails = ratio > 1 + suite.fail && !suite.reportOnly?.(name)
    const verdict: Verdict = fails
      ? 'fails'
      : ratio > 1 + REPORT
        ? 'worse'
        : ratio < 1 - REPORT
          ? 'better'
          : 'same'
    return { name, head: h, base: b, ratio, verdict }
  })
}

/** Whether the comparison fails: a measure worse than its suite allows, or one that is no longer measured. */
export const failed = (rows: readonly Row[]): boolean =>
  rows.some((r) => r.verdict === 'fails' || r.verdict === 'missing')

/** The rows as a Markdown table. */
export function table(rows: readonly Row[], base: string): string {
  const value = (v: number | undefined): string => (v === undefined ? '–' : v.toFixed(3))
  const lines = [
    `| Measure | ${base} | this | Ratio | |`,
    '| --- | ---: | ---: | ---: | --- |',
    ...rows.map(
      (r) =>
        `| ${r.name} | ${value(r.base)} | ${value(r.head)} | ${r.ratio === undefined ? '–' : r.ratio.toFixed(2)} | ${r.verdict} |`,
    ),
  ]
  return lines.join('\n')
}

/** Runs one measurement, and gives its values by name (the last line of its output). */
async function measure(command: string[]): Promise<Record<string, number>> {
  const proc = Bun.spawn(command, { stdout: 'pipe', stderr: 'inherit' })
  const out = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0) throw new Error(`${command.join(' ')} failed`)
  const parsed: unknown = JSON.parse(out.trim().split('\n').at(-1) ?? '{}')
  const results: Record<string, number> = {}
  if (parsed && typeof parsed === 'object')
    for (const [name, v] of Object.entries(parsed)) if (typeof v === 'number') results[name] = v
  return results
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const option = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const ref = option('base') ?? 'main'
  const name = option('suite') ?? 'reactivity'
  const suite = SUITES[name]
  if (!suite) throw new Error(`no suite "${name}": ${Object.keys(SUITES).join(', ')}`)
  const rounds = Number(option('rounds') ?? (name === 'server' ? 3 : 5))
  const dir = join(here, '.bench', 'base')
  const git = (...args: string[]): void => {
    const r = Bun.spawnSync(['git', ...args], { cwd: here, stdout: 'inherit', stderr: 'inherit' })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`)
  }
  if (existsSync(dir)) git('worktree', 'remove', '--force', dir)
  git('worktree', 'add', '--detach', dir, ref)
  try {
    suite.prepare?.(dir)
    const head: Record<string, number[]> = {}
    const base: Record<string, number[]> = {}
    const add = (into: Record<string, number[]>, results: Record<string, number>): void => {
      for (const [key, v] of Object.entries(results)) {
        const values = into[key] ?? []
        values.push(v)
        into[key] = values
      }
    }
    const run = async (from: number, to: number): Promise<void> => {
      for (let i = from; i < to; i++) {
        for (const side of roundOrder(i)) {
          if (side === 'head') add(head, await measure(suite.command(here, i === 0)))
          else add(base, await measure(suite.command(dir, i === 0)))
        }
        console.error(`round ${i + 1} of ${to}`)
      }
    }
    await run(0, rounds)
    let rows = compare(head, base, suite)
    // A failure is confirmed over as many rounds again, the median taken over all of them: a regression fails
    // both times, a busy moment on a shared runner (one measure 20% off with nothing changed) does not.
    if (failed(rows)) {
      console.error('a measure fails: confirming it over more rounds')
      await run(rounds, rounds * 2)
      rows = compare(head, base, suite)
    }
    const out = `### ${suite.title} against \`${ref}\`\n\n${table(rows, ref)}\n\nLower is better. Fails over ${suite.fail * 100}% worse${suite.reportOnly ? ' (but for the measures only reported)' : ''}; reported over ${REPORT * 100}%.\n`
    console.log(out)
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, out)
    if (failed(rows)) process.exitCode = 1
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}
