/**
 * The results of the runtime comparison (`benchmarks/runtimes.json`): their shape, checked whenever they are read, what
 * the page and the script work out of them, and when they are too old. `scripts/bench-runtimes.ts` writes the file and
 * `scripts/gen-performance.ts` makes the tables of `docs/guide/performance.md` from it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Infer, s } from '../packages/fyrqo/src/openapi/schema.ts'
import { versionsIn } from './release-changes.ts'

const ROOT = join(import.meta.dir, '..')
export const DATA_FILE = 'benchmarks/runtimes.json'
export const MEASURE = 'bun run bench:runtimes'

export const RUNTIMES = ['bun', 'node', 'deno', 'rust', 'duoryn'] as const
export type Runtime = (typeof RUNTIMES)[number]
export const RUNTIME_NAMES: Record<Runtime, string> = {
  bun: 'Bun',
  node: 'Node',
  deno: 'Deno',
  rust: 'Rust',
  duoryn: 'Duoryn',
}

export const KINDS = ['fyrqo', 'bare'] as const
export type Kind = (typeof KINDS)[number]

/** The routes of `benchmarks/runtimes/app`, by what they stand for. */
export const ROUTES = ['hello', 'orders', 'rows', 'notes', 'upstream', 'script'] as const
export type Route = (typeof ROUTES)[number]
export const ROUTE_NAMES: Record<Route, string> = {
  hello: 'Small JSON',
  orders: 'Checked JSON body',
  rows: 'Page with 50 rows',
  notes: 'Static file',
  upstream: 'Asks another server',
  script: 'Stays JavaScript',
}

/** One run: requests per second, milliseconds, microseconds of processor time per request, MiB, failed requests. */
const Round = s
  .object({
    rps: s.number().min(0),
    p50: s.number().min(0),
    p99: s.number().min(0),
    p999: s.number().min(0),
    cpu: s.number().min(0),
    memory: s.number().min(0),
    errors: s.integer().min(0),
  })
  .strict()
export type Round = Infer<typeof Round>

const Result = s
  .object({
    runtime: s.enum(RUNTIMES),
    route: s.enum(ROUTES),
    kind: s.enum(KINDS),
    rounds: s.array(Round).min(1),
  })
  .strict()
export type Result = Infer<typeof Result>

/** The servers that pass `/script` on to the JavaScript beside them: also measured beside many open connections. */
export const PASSING = ['rust', 'duoryn'] as const
/** The route of that measurement. Without further connections it is the usual one, which `results` has. */
export const PASSED: Route = 'script'

const Beside = s
  .object({
    runtime: s.enum(PASSING),
    /** How many further connections are open. */
    open: s.integer().min(1),
    rounds: s.array(Round).min(1),
  })
  .strict()
export type Beside = Infer<typeof Beside>

const Machine = s
  .object({
    name: s.string().min(1),
    processor: s.string().min(1),
    system: s.string().min(1),
    cpus: s.integer().min(1),
    serverCpus: s.integer().min(1),
    memoryMiB: s.integer().min(1),
  })
  .strict()
export type Machine = Infer<typeof Machine>

const Comparison = s
  .object({
    schema: s.literal(2),
    fyrqo: s
      .object({
        version: s.string().pattern('^\\d+\\.\\d+\\.\\d+$'),
        commit: s.string().pattern('^[0-9a-f]{40}$'),
        /** How many commits the measured code is past the release of `version`. */
        ahead: s.integer().min(0),
      })
      .strict(),
    date: s.string().pattern('^\\d{4}-\\d\\d-\\d\\d$'),
    machine: Machine,
    /** The version of each tool, by its name. */
    tools: s.record(s.string().min(1)),
    settings: s
      .object({
        rounds: s.integer().min(1),
        seconds: s.number().min(0),
        warmUp: s.number().min(0),
        connections: s.integer().min(1),
        upstreamConnections: s.integer().min(1),
        upstreamDelayMs: s.integer().min(0),
        /** Milliseconds after which each further connection of `beside` sends its next request. */
        openEveryMs: s.integer().min(1),
      })
      .strict(),
    results: s.array(Result).min(1),
    beside: s.array(Beside),
  })
  .strict()
export type Comparison = Infer<typeof Comparison>

/** The results in `text`, checked: a wrong or missing value stops with its place, and so does a result that is there twice. */
export function parseComparison(text: string): Comparison {
  const data = Comparison.parse(JSON.parse(text))
  const seen = new Set<string>()
  const keys = [
    ...data.results.map(({ runtime, route, kind }) => `${runtime} ${route} ${kind}`),
    ...data.beside.map(({ runtime, open }) => `${runtime} beside ${open}`),
  ]
  for (const key of keys) {
    if (seen.has(key)) throw new Error(`${DATA_FILE}: ${key} is there twice`)
    seen.add(key)
  }
  return data
}

export const readComparison = (): Comparison =>
  parseComparison(readFileSync(join(ROOT, DATA_FILE), 'utf8'))

/** The machine of the last results, also of ones with an older shape. */
export const lastMachine = (): Machine | undefined => {
  const file = join(ROOT, DATA_FILE)
  if (!existsSync(file)) return undefined
  return s.object({ machine: Machine }).parse(JSON.parse(readFileSync(file, 'utf8'))).machine
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  const upper = sorted[middle] ?? 0
  return sorted.length % 2 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2
}

/** The median of each measure over the rounds, all errors, and how far the rounds are apart (of the median, in requests per second). */
export interface Summary extends Round {
  spread: number
}

export function summary({ rounds }: Pick<Result, 'rounds'>): Summary {
  const of = (measure: keyof Round): number => median(rounds.map((round) => round[measure]))
  const rps = rounds.map((round) => round.rps)
  const middle = median(rps)
  return {
    rps: middle,
    p50: of('p50'),
    p99: of('p99'),
    p999: of('p999'),
    cpu: of('cpu'),
    memory: of('memory'),
    errors: rounds.reduce((sum, round) => sum + round.errors, 0),
    spread: middle > 0 ? (Math.max(...rps) - Math.min(...rps)) / middle : 0,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// When the results are too old.

/** `0.33` of `0.33.1`, as numbers that compare. */
function minorOf(version: string): readonly [number, number] {
  const [major, minor] = version.split('.').map(Number)
  if (major === undefined || minor === undefined || Number.isNaN(major + minor))
    throw new Error(`${version} is no version`)
  return [major, minor]
}

const older = (a: string, b: string): boolean => {
  const [x, y] = [minorOf(a), minorOf(b)]
  return x[0] < y[0] || (x[0] === y[0] && x[1] < y[1])
}

/** Whether one of the waiting changesets makes a new minor (or major) version of `fyrqo`. */
export const preparesMinor = (changesets: string[]): boolean =>
  changesets.some((text) => {
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    return /^["']?fyrqo["']?:\s*(minor|major)\s*$/m.test(front)
  })

/**
 * The minor version that the results may not be older than: the last one released before the one that is prepared.
 * `versions` are those of the changelog, the newest first.
 *
 * - A changeset for a minor version waits: the changelog's newest version is released, so it is that one.
 * - None waits: the newest version is either the one that the version pull request prepares, which nobody can have
 *   measured yet, or it has just been released. Both look the same in the files, so it is the minor before it.
 *
 * The version pull request takes the changesets away and adds a version in one step, so it asks for the same minor as
 * `main` did before it, and never fails when `main` passed.
 */
export function oldestAllowed(versions: string[], changesets: string[]): string {
  const [newest] = versions
  if (!newest) throw new Error('The changelog of fyrqo has no version')
  if (preparesMinor(changesets)) return newest
  return versions.find((version) => older(version, newest)) ?? newest
}

/** What is wrong with the age of results of `measured`, and what to do. Nothing when they are new enough. */
export function stale(
  measured: string,
  versions: string[],
  changesets: string[],
): string | undefined {
  const oldest = oldestAllowed(versions, changesets)
  if (!older(measured, oldest)) return undefined
  const [major, minor] = minorOf(oldest)
  return `${DATA_FILE} was measured with fyrqo ${measured}, and ${major}.${minor} is released. Measure again with \`${MEASURE}\` on the machine that it names (benchmarks/README.md says how), then run \`bun run gen\`.`
}

const CHANGELOG = join(ROOT, 'packages', 'fyrqo', 'CHANGELOG.md')
const CHANGESETS = join(ROOT, '.changeset')

/** The versions in the changelog of `fyrqo` and the changesets that wait, as `stale` takes them. */
export function releaseState(): { versions: string[]; changesets: string[] } {
  return {
    versions: versionsIn(readFileSync(CHANGELOG, 'utf8')).map(({ version }) => version),
    changesets: readdirSync(CHANGESETS)
      .filter((file) => file.endsWith('.md') && file !== 'README.md')
      .map((file) => readFileSync(join(CHANGESETS, file), 'utf8')),
  }
}
