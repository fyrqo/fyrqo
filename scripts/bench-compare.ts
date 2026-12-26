/**
 * Compares this checkout's runtime with another's (RFC 0017), on the same machine in the same run: the ratio of the
 * two holds from one machine to another where milliseconds do not.
 *
 *   bun scripts/bench-compare.ts [--base main] [--suite reactivity|server|capacity] [--rounds 5] [--report file.json]
 *
 * The base is checked out under `.bench/base` (inside the repo, so its imports find this checkout's packages), and
 * this checkout's benchmark runs against both in turn, round by round, so a busy moment falls on both. A failure is
 * confirmed over as many rounds again, and counts when it is there in those too. Each suite says how much worse fails and what is only
 * reported. In CI, the table goes to the job's summary.
 *
 * - `reactivity`: `benchmarks/reactivity.ts` against each runtime. Fails over 15% slower.
 * - `server`: `scripts/bench.ts` builds examples/basic with each checkout (the base gets its own `bun install`) and
 *   loads its TS and Rust servers. Throughput and peak memory fail over 10% worse; p99 and start-up, noisier on a
 *   shared runner, are reported.
 */
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { arch, availableParallelism, cpus, platform, release, totalmem } from 'node:os'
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

function installDependencies(root: string) {
  const r = Bun.spawnSync(['bun', 'install', '--frozen-lockfile'], {
    cwd: root,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if (r.exitCode !== 0) throw new Error('bun install in the base failed')
}

export const SUITES: Record<string, Suite> = {
  reactivity: {
    title: 'Reactivity',
    fail: 0.15,
    command: (root) => [
      'bun',
      // The core as a page gets it, without what only a server needs.
      '--define',
      '__FYRQO_BROWSER__:true',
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
    prepare: installDependencies,
  },
  capacity: {
    title: 'Server capacity (examples/basic)',
    fail: 0.15,
    reportOnly: (name) => !name.endsWith(': ms per request'),
    command: (root, first) => [
      'bun',
      join(here, 'scripts', 'bench.ts'),
      '--root',
      root,
      '--capacity',
      '--json',
      '--seconds',
      '2',
      '--connections',
      '12',
      ...(first ? [] : ['--no-build']),
    ],
    prepare: installDependencies,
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
  const upper = sorted[Math.floor(sorted.length / 2)] ?? 0
  // Of an even number of values, the middle lies between two.
  return sorted.length % 2 ? upper : (upper + (sorted[sorted.length / 2 - 1] ?? upper)) / 2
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

/**
 * The verdicts over all rounds, the first `rounds` and those that confirm them. A measure fails when it also fails in the
 * confirming rounds alone: a regression is there both times, a busy moment of a shared runner is not.
 */
export function confirmed(
  head: Record<string, readonly number[]>,
  base: Record<string, readonly number[]>,
  suite: Pick<Suite, 'fail' | 'reportOnly'>,
  rounds: number,
): Row[] {
  const later = (all: Record<string, readonly number[]>): Record<string, readonly number[]> =>
    Object.fromEntries(Object.entries(all).map(([name, values]) => [name, values.slice(rounds)]))
  const again = new Map(compare(later(head), later(base), suite).map((r) => [r.name, r.verdict]))
  return compare(head, base, suite).map((row) =>
    row.verdict === 'fails' && !['fails', 'missing'].includes(again.get(row.name) ?? 'fails')
      ? { ...row, verdict: 'worse' }
      : row,
  )
}

/** Whether the comparison fails: a measure worse than its suite allows, or one that is no longer measured. */
export const failed = (rows: readonly Row[]): boolean =>
  rows.some((r) => r.verdict === 'fails' || r.verdict === 'missing')

interface Measurements {
  suite: string
  baseline: { ref: string; commit: string }
  candidate: string
  rounds: number
  measured: number
  head: Record<string, number[]>
  base: Record<string, number[]>
  rustc?: string
}

/** Public evidence contains only selected system fields, never a runner's environment or paths. */
export function comparisonReport(data: Measurements, env: Record<string, string | undefined>) {
  const suite = SUITES[data.suite]
  if (!suite || !Object.hasOwn(SUITES, data.suite)) throw new Error('Unknown benchmark suite')
  const rows =
    data.measured > data.rounds
      ? confirmed(data.head, data.base, suite, data.rounds)
      : compare(data.head, data.base, suite)
  return {
    format: 1,
    createdAt: new Date().toISOString(),
    suite: data.suite,
    baseline: data.baseline,
    candidate: data.candidate,
    ...(env.GITHUB_RUN_ID
      ? {
          ci: {
            repository: env.GITHUB_REPOSITORY,
            run: env.GITHUB_RUN_ID,
            attempt: env.GITHUB_RUN_ATTEMPT,
            job: env.GITHUB_JOB,
            pullRequest: env.BENCH_PR,
            pullRequestHead: env.BENCH_HEAD_SHA,
          },
        }
      : {}),
    tools: { bun: Bun.version, bunRevision: Bun.revision, rustc: data.rustc },
    system: {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      parallelism: availableParallelism(),
      memoryBytes: totalmem(),
    },
    rounds: data.rounds,
    order: Array.from({ length: data.measured }, (_, index) => roundOrder(index)),
    thresholds: {
      fail: suite.fail,
      report: REPORT,
      reportOnly: rows.filter((row) => suite.reportOnly?.(row.name)).map((row) => row.name),
    },
    samples: { head: data.head, base: data.base },
    rows,
    passed: !failed(rows),
  }
}

function version(cwd: string, command: string[]): string {
  const result = Bun.spawnSync(command, { cwd, stdout: 'pipe', stderr: 'inherit' })
  if (result.exitCode !== 0) throw new Error(`Could not identify ${command[0]}`)
  return result.stdout.toString().trim()
}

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
  if (!Object.keys(results).length || Object.values(results).some((x) => !Number.isFinite(x)))
    throw new Error('The benchmark returned no usable measurements')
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
  if (!suite || !Object.hasOwn(SUITES, name))
    throw new Error(`no suite "${name}": ${Object.keys(SUITES).join(', ')}`)
  const report = option('report')
  if (argv.includes('--report') && (!report || report.startsWith('--')))
    throw new Error('Use --report <file.json>')
  const rounds = Number(option('rounds') ?? (name === 'reactivity' ? 5 : 3))
  if (!Number.isSafeInteger(rounds) || rounds < 1)
    throw new Error('Use a positive integer for --rounds')
  const dir = join(here, '.bench', 'base')
  const git = (...args: string[]): void => {
    const r = Bun.spawnSync(['git', ...args], { cwd: here, stdout: 'inherit', stderr: 'inherit' })
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`)
  }
  if (existsSync(dir)) git('worktree', 'remove', '--force', dir)
  git('worktree', 'add', '--detach', dir, ref)
  try {
    const commit = ['git', 'rev-parse', 'HEAD']
    const revisions = report
      ? { baseline: { ref, commit: version(dir, commit) }, candidate: version(here, commit) }
      : undefined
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
    let measured = rounds
    let rows = compare(head, base, suite)
    // A failure is confirmed over as many rounds again.
    if (failed(rows)) {
      console.error('a measure fails: confirming it over more rounds')
      measured = rounds * 2
      await run(rounds, measured)
      rows = confirmed(head, base, suite, rounds)
    }
    const out =
      name === 'capacity'
        ? capacityTable(rows, ref)
        : `### ${suite.title} against \`${ref}\`\n\n${table(rows, ref)}\n\nLower is better. Fails over ${suite.fail * 100}% worse${suite.reportOnly ? ' (but for the measures only reported)' : ''}; reported over ${REPORT * 100}%.\n`
    if (name === 'capacity' && argv.includes('--record'))
      appendFileSync(join(here, 'benchmarks/README.md'), `\n${out}`)
    let digest = ''
    if (report && revisions) {
      const evidence = comparisonReport(
        {
          suite: name,
          ...revisions,
          rounds,
          measured,
          head,
          base,
          ...(name === 'reactivity' ? {} : { rustc: version(here, ['rustc', '--version']) }),
        },
        process.env,
      )
      const contents = `${JSON.stringify(evidence, null, 2)}\n`
      writeFileSync(report, contents)
      digest = `\n${name} JSON SHA-256 \`${Bun.SHA256.hash(contents, 'hex')}\`\n`
    }
    console.log(out + digest)
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, out + digest)
    if (failed(rows)) process.exitCode = 1
  } finally {
    git('worktree', 'remove', '--force', dir)
  }
}

/** The release comparison is in successful requests per second. Latency includes only successful replies. */
export function capacityTable(rows: readonly Row[], ref: string): string {
  const index = new Map(rows.map((row) => [row.name, row]))
  const rate = (v: number | undefined) => (v ? String(Math.round(1000 / v)) : '–')
  const table = [
    `### Server capacity against \`${ref}\``,
    '',
    '| Server / workers / route | Release req/s | PR req/s | Normal p99 ms | Normal 503s | Load req/s | Load p99 ms | Load 503s | CPU % | RSS MiB | Growth MiB | Check |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ]
  for (const row of rows) {
    if (!row.name.endsWith(': ms per request')) continue
    const label = row.name.slice(0, -': ms per request'.length)
    const stat = (s: string) => index.get(`${label}: ${s}`)?.head
    const show = (s: string, places = 0) => stat(s)?.toFixed(places) ?? '–'
    table.push(
      `| ${label} | ${rate(row.base)} | ${rate(row.head)} | ${show('normal p99 ms')} | ${show('normal 503')} | ${rate(stat('load ms per request'))} | ${show('load p99 ms')} | ${show('load 503')} | ${show('load CPU %', 1)} | ${show('load RSS MiB', 1)} | ${show('load RSS growth MiB', 1)} | ${row.verdict} |`,
    )
  }
  return (
    table.join('\n') +
    '\n\nMedians, 12 normal and 144 load connections. A 15% increase in time per successful request at normal load fails. CPU and memory include child workers. Each 503 must supply Retry-After. See benchmarks/README.md for the bounds.\n'
  )
}
