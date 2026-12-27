/**
 * The checks CI runs on a pull request, run here before the push. A failure there costs a round trip of ten
 * minutes and a second push; the same failure here costs the step.
 *
 *   bun run preflight            CI's main job: generated files, lint, types, tests with coverage, sizes
 *   bun run preflight --oldest   and the unit tests on the oldest Bun that `engines` promises (`scripts/oldest-bun.ts`)
 *   bun run preflight --rust     and the Rust job (fmt, clippy, tests, wasm32) with the TS ↔ Rust parity run
 *   bun run preflight --e2e      and the browser and adapter tests (Chrome; CHROME_PATH)
 *   bun run preflight --codeql   and GitHub's code scanning (`scripts/codeql.ts`; needs the CodeQL CLI)
 *   bun run preflight --bench    and the benchmarks against the base, with CI's thresholds (measured, never cached)
 *
 * The checks run as units (`scripts/registry.json`): the unit tests one area of `fyrqo` (or one script's test) at
 * a time, then the coverage check over all of their reports; fmt, clippy and the tests one crate at a time; the
 * parity run one example at a time; the e2e tests one file at a time. Every unit runs, also after one has failed,
 * and the last line names the failures: `PREFLIGHT OK (<n> run, <m> cached)`, `PREFLIGHT FAILED: <units>`, or
 * `PREFLIGHT INCOMPLETE: <units>` when nothing failed and a test run skipped a test or had `.only`. Each unit's
 * output is in `.preflight/<unit>.log`. `PREFLIGHT_WRAP` is put in front of every command (a memory limit, a lock).
 *
 * What passed is not run again while nothing it depends on changes (`scripts/preflight-cache.ts`; what each unit
 * depends on is in the registry): `cached <unit> (passed <date>)`. The results are in `.preflight/status.json`.
 *   bun run preflight --affected   runs nothing: each unit that would run, and why (the path from what changed)
 *   bun run preflight --no-cache   runs everything, and writes every result again
 *   bun run preflight --status     the results, the tree each was taken at, and whether they hold for the tree now
 *
 * Every unit run is added to `.preflight/history.jsonl` with its duration and peak memory: a unit much slower or
 * heavier than its recent passes on this machine is reported (`slower …`), and so is one that passed and failed on
 * the same inputs (`flaky …`). Both are warnings (`scripts/preflight-history.ts`).
 * CI runs these same units, and keeps their passes on the branch `preflight-results` (scripts/preflight-results.ts):
 * a unit any run passed with the same inputs (a pull request's, main's) is not run again, by any later run.
 *   bun run preflight --rust --no-main --except=parity:   a job's units alone (CI's jobs run in parallel)
 *   bun run preflight --rust --no-main --only=parity:     `--only` and `--except` take unit id prefixes, by commas
 * Under `CI`, the log of a unit that did not pass is printed, since the runner's files are gone after the run.
 *   --allow-incomplete   a run whose only fault is a skipped test (a tool the runner lacks) ends 0, not 2
 * A selection that leaves no unit to check is an error: a renamed unit or a mistyped prefix never passes as empty.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { merge } from './coverage-check.ts'
import { oldestBun } from './oldest-bun.ts'
import {
  cached,
  environment,
  Hasher,
  hasOnly,
  keepReport,
  keptReport,
  passOf,
  readJunit,
  record,
  verdict,
  why,
} from './preflight-cache.ts'
import {
  appendHistory,
  flaky,
  HISTORY,
  type HistoryEntry,
  machine,
  readHistory,
  regressions,
} from './preflight-history.ts'
import { endOfLog } from './preflight-log.ts'
import { fileName, loadStore, type RunRecord, saveStore, treeState } from './preflight-records.ts'
import { generate, type Job, type Registry } from './registry.ts'

const ROOT = join(import.meta.dir, '..')
const LOGS = join(ROOT, '.preflight')
/** Where the coverage check reads the merged reports of the unit tests. */
const MERGED = '.preflight/coverage.lcov'

/** The flags that add a job, and the flags of the cache. */
export const JOB_FLAGS: Record<string, Job> = {
  '--oldest': 'oldest',
  '--rust': 'rust',
  '--e2e': 'e2e',
  '--codeql': 'codeql',
}
const CACHE_FLAGS = ['--affected', '--status', '--no-cache', '--no-main', '--allow-incomplete']
/** The flags with a value: unit id prefixes, by commas. */
const PREFIX_FLAGS = ['--only=', '--except=']

/** What a run keeps of its plan: without the main job's units (`--no-main`), and by unit id prefix. */
export function select(
  reg: Registry,
  ids: string[],
  options: { noMain?: boolean; only?: string[]; except?: string[] },
): string[] {
  const starts = (id: string, prefixes: string[]) => prefixes.some((p) => id.startsWith(p))
  return ids.filter(
    (id) =>
      !(options.noMain && reg.units[id]?.job === 'main') &&
      (!options.only?.length || starts(id, options.only)) &&
      !(options.except?.length && starts(id, options.except)),
  )
}

/**
 * How a run ends: 1 when a unit failed, 2 when one did not run whole (a skipped test, `.only`) unless that is
 * allowed (CI: a test skipped for want of a tool on the runner), else 0.
 */
export function outcome(failed: number, incomplete: number, allowIncomplete: boolean): 0 | 1 | 2 {
  if (failed > 0) return 1
  return incomplete > 0 && !allowIncomplete ? 2 : 0
}

/** The arguments that are no flag of the preflight's. */
export function unknownFlags(args: string[]): string[] {
  return args.filter(
    (a) =>
      !(a in JOB_FLAGS) && !CACHE_FLAGS.includes(a) && !PREFIX_FLAGS.some((f) => a.startsWith(f)),
  )
}

/** Whether a selection leaves a unit to check (the producers alone check nothing). */
export function checksSomething(reg: Registry, ids: string[]): boolean {
  return ids.some((id) => reg.units[id]?.kind !== 'producer')
}

/** The prefixes a flag such as `--only=parity:,wasm32` gives; none when it is not there. */
const prefixes = (args: string[], flag: string): string[] =>
  args
    .filter((a) => a.startsWith(flag))
    .flatMap((a) => a.slice(flag.length).split(','))
    .filter(Boolean)

const git = (...args: string[]): string =>
  Bun.spawnSync(['git', ...args], { cwd: ROOT })
    .stdout.toString()
    .trim()

/** The commit the branch left `main` at: what CI compares a pull request with. */
function base(): string | undefined {
  const found = Bun.spawnSync(['git', 'merge-base', 'HEAD', 'origin/main'], { cwd: ROOT })
  const sha = found.stdout.toString().trim()
  return found.exitCode === 0 && sha ? sha : undefined
}

/**
 * The environment without git's `GIT_*` variables. A git hook exports `GIT_DIR` (the pre-push hook runs this
 * preflight), and a git command under it acts on that repository whatever its directory: a test's `git init` or
 * `git commit` in a scratch directory then re-initialises the real one as bare and commits onto its branches. Passed
 * as `env` explicitly: Bun's spawn copies the environment the process started with, not `process.env` as changed.
 */
export function withoutGit(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (!k.startsWith('GIT_') && v !== undefined) out[k] = v
  return out
}

/**
 * A warning when `origin/main` (as last fetched) has commits this branch lacks: CI tests a pull request merged with
 * main, this run the branch alone, so a generated file both change (`scripts/registry.json`) passes here and fails
 * there. `undefined` when the branch has all of main, on main itself, or without an `origin/main`.
 */
export function behindMain(root: string): string | undefined {
  const git = (...args: string[]) =>
    Bun.spawnSync(['git', ...args], { cwd: root, env: withoutGit() })
  if (git('rev-parse', '--abbrev-ref', 'HEAD').stdout.toString().trim() === 'main') return undefined
  const count = git('rev-list', '--count', 'HEAD..origin/main')
  const n = Number(count.stdout.toString().trim())
  if (count.exitCode !== 0 || !(n > 0)) return undefined
  return `behind origin/main by ${n} commit${n === 1 ? '' : 's'}: CI tests the merge with main. Rebase (git rebase origin/main), run \`bun run gen\` and commit what it changes, then run this again.`
}

/**
 * The environment of a unit, also without the desktop of whoever runs it: a headless Chrome still asks the desktop for
 * some things over the session bus (a colour from the screen), and the desktop then waits for a person's click. The code
 * scanning alone keeps it: `gh` has its token from there. `bin`: the folder of the `bun` it runs on.
 */
export function unitEnv(
  job: Job | undefined,
  bin?: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out = withoutGit(env)
  if (job !== 'codeql') {
    for (const name of ['DISPLAY', 'WAYLAND_DISPLAY']) delete out[name]
    out.DBUS_SESSION_BUS_ADDRESS = 'disabled:'
  }
  if (bin) out.PATH = [bin, out.PATH].join(delimiter)
  return out
}

/** The units of a run, in the registry's order: the main job's, and those of the jobs the flags add. */
export function plan(reg: Registry, jobs: Set<Job>, from: string | undefined): string[] {
  return Object.entries(reg.units)
    .filter(([id, u]) => jobs.has(u.job) && (id !== 'feature-docs' || from !== undefined))
    .map(([id]) => id)
}

/** Whether a unit is a unit test whose coverage the coverage check reads. */
const reports = (reg: Registry, id: string): boolean =>
  reg.units.coverage?.after?.includes(id) ?? false

/** The command a unit runs here: with the base commit, a JUnit report, a coverage report. */
export function command(
  reg: Registry,
  id: string,
  options: { base?: string; junit: string; coverage: string },
): string[] {
  const unit = reg.units[id]
  const cmd = unit?.cmd ?? []
  if (id === 'feature-docs' && options.base) return [...cmd, options.base]
  if (id === 'coverage') return [...cmd, MERGED, '--merged']
  if (unit?.kind !== 'test') return cmd
  const extra = [`--reporter=junit`, `--reporter-outfile=${options.junit}`]
  if (reports(reg, id))
    extra.push('--coverage', '--coverage-reporter=lcov', `--coverage-dir=${options.coverage}`)
  return [...cmd.slice(0, 2), ...extra, ...cmd.slice(2)]
}

/** `--status`: the store, the tree each result was taken at, and which units pass at the tree as it is now. */
function status(reg: Registry): void {
  const store = loadStore()
  const ids = plan(reg, new Set<Job>(['main', 'oldest', 'rust', 'e2e', 'codeql']), base())
  const state = treeState()
  const env = environment(state.blobs, { rust: true, e2e: true, base: base(), codeql: true })
  const hasher = new Hasher(reg, state.blobs, env)
  console.log(
    store.tree
      ? `Last run at tree ${store.tree} (commit ${store.commit}, ${store.date}). The tree now: ${state.tree}.`
      : 'No run recorded here yet.',
  )
  let current = 0
  const not: string[] = []
  const checked = ids.filter((id) => reg.units[id]?.kind !== 'producer')
  for (const id of checked) {
    const r = store.units[id]
    const pass = passOf(r, hasher.hash(id))
    if (pass) current++
    else not.push(id)
    if (r)
      console.log(
        `${r.result.padEnd(10)} ${id} ${r.date} ${r.seconds}s at tree ${r.tree}${pass ? (pass.hash === r.hash ? '' : ` (holds: passed ${pass.date})`) : ' (its inputs changed since)'}${r.passes?.length ? `, ${r.passes.length} pass(es) kept` : ''}`,
      )
  }
  console.log(
    not.length
      ? `${current} of ${checked.length} units pass at tree ${state.tree}; not: ${not.slice(0, 20).join(' ')}${not.length > 20 ? ` and ${not.length - 20} more` : ''}`
      : `Every unit of \`bun run preflight --oldest --rust --e2e --codeql\` passed at tree ${state.tree}.`,
  )
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const unknown = unknownFlags(args)
  if (unknown.length) {
    console.error(
      `Unknown: ${unknown.join(' ')}. The flags are ${[...Object.keys(JOB_FLAGS), ...CACHE_FLAGS, ...PREFIX_FLAGS.map((f) => `${f}<prefixes>`)].join(', ')}.`,
    )
    process.exit(2)
  }
  const reg = generate()
  if (args.includes('--status')) {
    status(reg)
    process.exit(0)
  }
  const noCache = args.includes('--no-cache')
  const jobs = new Set<Job>(['main'])
  for (const a of args) {
    const job = JOB_FLAGS[a]
    if (job) jobs.add(job)
  }
  const from = base()
  const ids = select(reg, plan(reg, jobs, from), {
    noMain: args.includes('--no-main'),
    only: prefixes(args, '--only='),
    except: prefixes(args, '--except='),
  })
  if (!checksSomething(reg, ids)) {
    console.error(
      `Nothing to check: ${args.join(' ')} leaves no unit of the registry (a prefix that matches none?).`,
    )
    process.exit(1)
  }
  const wrap = (process.env.PREFLIGHT_WRAP ?? '').split(' ').filter(Boolean)
  mkdirSync(LOGS, { recursive: true })
  const store = loadStore()
  const state = treeState()
  const env = environment(state.blobs, {
    rust: Bun.which('rustc') !== null,
    e2e: jobs.has('e2e'),
    ...(from ? { base: from } : {}),
    codeql: jobs.has('codeql'),
  })
  const hasher = new Hasher(reg, state.blobs, env)
  /** A unit is skipped on a recorded pass of its hash; a unit test also needs its coverage report, unchanged. */
  const skips = (id: string): boolean =>
    cached(store.units[id], hasher.hash(id), id, noCache) &&
    (!reports(reg, id) || keptReport(id, hasher.hash(id), state.blobs).lcov !== undefined)
  const producers = ids.filter((id) => reg.units[id]?.kind === 'producer')
  const checks = ids.filter((id) => reg.units[id]?.kind !== 'producer')
  const needed = noCache || checks.some((id) => !skips(id))

  if (args.includes('--affected')) {
    let n = 0
    for (const id of ids) {
      const producer = producers.includes(id)
      if (producer ? !needed : skips(id)) continue
      n++
      const reasons = producer
        ? ['it makes what the units below need']
        : why(id, store.units[id], hasher, noCache)
      console.log(`${id}: ${reasons[0]}`)
      for (const r of reasons.slice(1)) console.log(`    ${r}`)
    }
    console.log(`AFFECTED: ${n} to run, ${ids.length - n} cached (at tree ${state.tree})`)
    process.exit(0)
  }

  const commit = git('rev-parse', 'HEAD')
  // Local time, written as 2026-12-12 14:05.
  const now = (): string => new Date().toLocaleString('sv').slice(0, 16)
  const failed: string[] = []
  const incomplete: string[] = []
  let ran = 0
  let kept = 0
  const remember = (
    id: string,
    v: Pick<RunRecord, 'result' | 'pass' | 'fail' | 'skip'>,
    seconds: number,
  ): void => {
    record(store, id, {
      hash: hasher.hash(id),
      ...v,
      seconds,
      date: now(),
      commit,
      tree: state.tree,
      env: hasher.envOf(id),
    })
    Object.assign(store, { tree: state.tree, commit, date: now() })
    saveStore(store, state.blobs, state.tree)
  }
  /** Runs one command, its output to the unit's log. */
  /** This run's units, for the history: how long each took and its peak memory. */
  const runs: HistoryEntry[] = []
  const where = machine()
  /** Runs one command, its output to the unit's log; its peak memory (the whole process tree) is noted. */
  const execute = (cmd: string[], log: string, id?: string): { code: number; seconds: number } => {
    const job = id ? reg.units[id]?.job : undefined
    // Installed the first time.
    const bin = job === 'oldest' ? oldestBun(ROOT) : undefined
    const started = performance.now()
    // Without `GIT_*` (see `withoutGit`): the pre-push hook's `GIT_DIR` would reach every test's git commands.
    const r = Bun.spawnSync([...wrap, ...cmd], {
      cwd: ROOT,
      env: unitEnv(job, bin),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    writeFileSync(log, `$ ${cmd.join(' ')}\n${r.stdout.toString()}${r.stderr.toString()}`)
    const seconds = Math.round((performance.now() - started) / 100) / 10
    if (id)
      runs.push({
        unit: id,
        hash: reg.units[id] ? hasher.hash(id) : '',
        result: r.exitCode === 0 ? 'pass' : 'fail',
        seconds,
        peakMb: Math.round(Number(r.resourceUsage?.maxRSS ?? 0) / 2 ** 20),
        date: now(),
        machine: where,
      })
    return { code: r.exitCode ?? 1, seconds: Math.round(seconds) }
  }
  const show = (
    id: string,
    result: RunRecord['result'],
    seconds: number,
    log: string,
    note = '',
  ): void => {
    console.log(
      `${result === 'pass' ? 'pass ' : result === 'fail' ? 'FAIL ' : 'INCOMPLETE'} ${id} (${seconds}s${note ? `; ${note}` : ''})${result === 'pass' ? '' : `  → ${log}`}`,
    )
    // On CI the log is gone with the runner: what failed and its end go into the job's output.
    if (process.env.CI && result !== 'pass' && existsSync(log))
      console.log(endOfLog(readFileSync(log, 'utf8')))
  }

  for (const id of ids) {
    const unit = reg.units[id]
    if (!unit) continue
    const log = join(LOGS, `${fileName(id)}.log`)
    if (unit.kind === 'producer') {
      if (!needed) {
        kept++
        console.log(`cached ${id} (nothing that runs needs it)`)
        continue
      }
      const r = execute(unit.cmd, log, id)
      ran++
      if (r.code !== 0) failed.push(id)
      show(id, r.code === 0 ? 'pass' : 'fail', r.seconds, log)
      continue
    }
    if (skips(id)) {
      kept++
      console.log(`cached ${id} (passed ${passOf(store.units[id], hasher.hash(id))?.date ?? '?'})`)
      continue
    }

    if (id === 'coverage') {
      // The reports of the unit tests, each kept with its pass: one that did not pass leaves nothing to check.
      const before = (unit.after ?? []).filter((a) => ids.includes(a))
      const missing = before.filter(
        (a) => keptReport(a, hasher.hash(a), state.blobs).lcov === undefined,
      )
      if (missing.length) {
        writeFileSync(log, `No passing coverage report of: ${missing.join(' ')}\n`)
        remember(id, { result: 'incomplete', pass: 0, fail: 0, skip: 0 }, 0)
        if (!failed.some((f) => missing.includes(f))) incomplete.push(id)
        console.log(`skip  ${id}: ${missing.length} unit test run(s) did not pass`)
        continue
      }
      const lcovs = before.map((a) => keptReport(a, hasher.hash(a), state.blobs).lcov ?? '')
      writeFileSync(join(ROOT, MERGED), merge(lcovs))
      let r = execute(command(reg, id, { junit: '', coverage: '' }), log)
      let note = `${before.length} reports`
      if (r.code !== 0) {
        // Close to the bar, or under it: the whole run decides, as CI runs it.
        const whole = execute(['bun', 'run', 'test:coverage'], log)
        r = { code: whole.code, seconds: r.seconds + whole.seconds }
        note = 'the merged reports fell short; the whole run decided'
      }
      ran++
      const v = verdict(r.code, undefined, [])
      remember(id, v, r.seconds)
      if (v.result === 'fail') failed.push(id)
      show(id, v.result, r.seconds, log, note)
      continue
    }

    const junit = join(LOGS, `${fileName(id)}.xml`)
    const coverage = join(LOGS, 'coverage-run', fileName(id))
    rmSync(junit, { force: true })
    rmSync(coverage, { recursive: true, force: true })
    const r = execute(
      command(reg, id, { ...(from ? { base: from } : {}), junit, coverage }),
      log,
      id,
    )
    ran++
    const report =
      unit.kind === 'test' && existsSync(junit) ? readJunit(readFileSync(junit, 'utf8')) : undefined
    const only = unit.kind === 'test' ? hasOnly(hasher.closure(id).files) : []
    const v = verdict(r.code, report, only)
    if (v.result === 'pass' && reports(reg, id)) {
      const lcov = join(coverage, 'lcov.info')
      // No report at all: the tests loaded no file the coverage counts (a script's own test).
      const text = existsSync(lcov) ? readFileSync(lcov, 'utf8') : ''
      keepReport(id, hasher.hash(id), text, state.blobs)
    }
    remember(id, v, r.seconds)
    const last = runs.at(-1)
    if (last?.unit === id) last.result = v.result
    if (v.result === 'fail') failed.push(id)
    if (v.result === 'incomplete') incomplete.push(id)
    show(
      id,
      v.result,
      r.seconds,
      log,
      v.result === 'incomplete' ? `${v.skip} skipped, no test, or a test file with .only` : '',
    )
  }
  // `--bench`: the benchmarks against the base, as CI runs them on a pull request (measured, never cached).
  if (args.includes('--bench')) {
    for (const suite of ['reactivity', 'server']) {
      const id = `bench:${suite}`
      const log = join(LOGS, `${fileName(id)}.log`)
      const r = execute(
        ['bun', 'scripts/bench-compare.ts', '--base', from ?? 'origin/main', '--suite', suite],
        log,
        id,
      )
      ran++
      if (r.code !== 0) failed.push(id)
      show(id, r.code === 0 ? 'pass' : 'fail', r.seconds, log)
    }
  }
  // Trends (RFC 0029): slower or heavier than usual, and flaky units. Reported, never failing the run.
  const history = join(ROOT, HISTORY)
  const past = readHistory(history)
  appendHistory(history, runs)
  for (const line of regressions(past, runs)) console.log(`slower ${line}`)
  for (const line of flaky([...past, ...runs])) console.log(`flaky  ${line}`)
  const counts = `(${ran} run, ${kept} cached)`
  const behind = behindMain(ROOT)
  if (behind) console.log(`warning: ${behind}`)
  const code = outcome(failed.length, incomplete.length, args.includes('--allow-incomplete'))
  if (failed.length) console.log(`PREFLIGHT FAILED: ${failed.join(' ')} ${counts}`)
  else if (incomplete.length) console.log(`PREFLIGHT INCOMPLETE: ${incomplete.join(' ')} ${counts}`)
  else console.log(`PREFLIGHT OK ${counts}`)
  process.exit(code)
}
