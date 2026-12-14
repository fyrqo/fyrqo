/**
 * The preflight's memory of how its units ran (RFC 0029): one line per unit per run in `.preflight/history.jsonl`
 * (git-ignored), with its duration and peak memory. From it, after each run:
 *
 * - a unit much slower or heavier than the median of its recent passes on this machine is reported (a warning:
 *   machines and moments vary, so it never fails the run);
 * - a unit whose inputs did not change but whose result did is flaky, reported every run until it passes steadily.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'

export const HISTORY = '.preflight/history.jsonl'
/** Lines kept: older runs are dropped when the file passes this. */
const KEEP = 5000
/** The recent passes a unit is compared with. */
const WINDOW = 10
/** Fewer passes than this on record: too few to judge. */
const MIN_RUNS = 3
/** Slower or heavier by this factor, and by at least the absolute margins below, is reported. */
const FACTOR = 1.5
const MIN_SECONDS = 3
const MIN_MB = 64
/** Flakiness is looked for in this many recent runs of a unit. */
const FLAKY_WINDOW = 20

export interface HistoryEntry {
  unit: string
  /** The hash of the unit's inputs (the preflight's cache key). */
  hash: string
  result: 'pass' | 'fail' | 'incomplete'
  seconds: number
  /** Peak resident memory of the unit's process tree, in MB. */
  peakMb: number
  date: string
  /** Runs are compared only on the same machine. */
  machine: string
}

/** This machine, as far as timings go: its CPU model and count, and its memory. */
export function machine(): string {
  const c = cpus()
  return `${c[0]?.model ?? 'cpu'} x${c.length}, ${Math.round(totalmem() / 2 ** 30)} GB`
}

/** Every recorded run, oldest first; lines that don't parse are skipped. */
export function readHistory(file: string): HistoryEntry[] {
  if (!existsSync(file)) return []
  const out: HistoryEntry[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue
    try {
      const v: unknown = JSON.parse(line)
      if (isEntry(v)) out.push(v)
    } catch {}
  }
  return out
}

const isEntry = (v: unknown): v is HistoryEntry =>
  typeof v === 'object' &&
  v !== null &&
  typeof Reflect.get(v, 'unit') === 'string' &&
  typeof Reflect.get(v, 'hash') === 'string' &&
  typeof Reflect.get(v, 'seconds') === 'number' &&
  typeof Reflect.get(v, 'peakMb') === 'number' &&
  typeof Reflect.get(v, 'machine') === 'string' &&
  ['pass', 'fail', 'incomplete'].includes(String(Reflect.get(v, 'result')))

/** Adds runs to the history, trimming it to the most recent `KEEP` lines. */
export function appendHistory(file: string, entries: HistoryEntry[]): void {
  if (entries.length === 0) return
  appendFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(''))
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  if (lines.length > KEEP) writeFileSync(file, `${lines.slice(-KEEP).join('\n')}\n`)
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2
}

/**
 * This run's units that took much longer or more memory than the median of their last passes on this machine:
 * `"unit-test-server: 41s, usually 12s"`.
 */
export function regressions(past: HistoryEntry[], now: HistoryEntry[]): string[] {
  const out: string[] = []
  for (const run of now) {
    if (run.result !== 'pass') continue
    const before = past
      .filter((p) => p.unit === run.unit && p.machine === run.machine && p.result === 'pass')
      .slice(-WINDOW)
    if (before.length < MIN_RUNS) continue
    const seconds = median(before.map((p) => p.seconds))
    const mb = median(before.map((p) => p.peakMb))
    const notes: string[] = []
    if (run.seconds > seconds * FACTOR && run.seconds - seconds >= MIN_SECONDS)
      notes.push(`${run.seconds}s, usually ${seconds}s`)
    if (run.peakMb > mb * FACTOR && run.peakMb - mb >= MIN_MB)
      notes.push(`${run.peakMb} MB at peak, usually ${mb} MB`)
    if (notes.length) out.push(`${run.unit}: ${notes.join('; ')}`)
  }
  return out
}

/**
 * Units that both passed and failed on the same inputs in their recent runs: the result depends on something
 * the inputs don't name (timing, order, the network). `"e2e:navigation: 2 of 7 runs failed on the same inputs"`.
 */
export function flaky(history: HistoryEntry[]): string[] {
  const byUnit = new Map<string, HistoryEntry[]>()
  for (const e of history) {
    if (e.result === 'incomplete') continue
    const list = byUnit.get(e.unit) ?? []
    list.push(e)
    byUnit.set(e.unit, list)
  }
  const out: string[] = []
  for (const [unit, runs] of byUnit) {
    const recent = runs.slice(-FLAKY_WINDOW)
    const byHash = new Map<string, { pass: number; fail: number }>()
    for (const r of recent) {
      const n = byHash.get(r.hash) ?? { pass: 0, fail: 0 }
      n[r.result === 'pass' ? 'pass' : 'fail']++
      byHash.set(r.hash, n)
    }
    for (const n of byHash.values())
      if (n.pass > 0 && n.fail > 0) {
        out.push(`${unit}: ${n.fail} of ${n.pass + n.fail} runs failed on the same inputs`)
        break
      }
  }
  return out
}
