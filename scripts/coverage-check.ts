/**
 * The coverage bar across the shipped packages, weighted by size, from `coverage/lcov.info`.
 * It is a ratchet: today's level (83% of lines), raised as tests are added; the goal is 90%. Bun's own `coverageThreshold` applies to every single file,
 * which would fail on code the e2e and parity suites cover rather than unit tests.
 *
 *   bun test packages scripts --coverage --coverage-reporter=lcov && bun scripts/coverage-check.ts
 *   bun scripts/coverage-check.ts <lcov file>   the same over another report
 *   bun scripts/coverage-check.ts <lcov file> --merged   a report merged from several runs (the preflight's, one
 *                                                         per unit): the line bar is MERGED_MARGIN higher
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const BAR = { lines: 0.83, functions: 0.85 }

/**
 * How far above the line bar a merged report must be (`--merged`). Lines merge as a union, and a test can hit a
 * line alone that it misses beside the others (an import cached by an earlier file): measured on 2026-12-13, the
 * union of the per-area reports was 0.02 points above the whole run. Within this margin the whole run decides.
 */
export const MERGED_MARGIN = 0.005

/**
 * Lines and functions covered, over the packages' own sources only: tests also import what they
 * build (bundled Workers and servers in a temp dir), which is not code we ship as written.
 */
export function totals(lcov: string): { lines: number; functions: number } {
  const shipped = lcov
    .split(/^end_of_record$/m)
    .filter((r) => /^SF:packages\//m.test(r))
    .join('\n')
  const sum = (key: string): number =>
    [...shipped.matchAll(new RegExp(`^${key}:(\\d+)$`, 'gm'))].reduce((n, m) => n + Number(m[1]), 0)
  return { lines: sum('LH') / sum('LF'), functions: sum('FNH') / sum('FNF') }
}

/**
 * Several reports as one, as if their tests had run together: a line is hit when any report hits it. Bun's
 * report counts a file's functions (`FNF`, `FNH`) but does not name them, so the functions hit are the most any
 * one report hit: never more than one run of all the tests would count, so a merged report that passes the bar
 * means the whole run passes it too (the preflight runs the whole suite when a merged report falls short).
 */
export function merge(reports: string[]): string {
  const files = new Map<string, { lines: Map<number, number>; fnf: number; fnh: number }>()
  for (const report of reports)
    for (const record of report.split(/^end_of_record$/m)) {
      const source = /^SF:(.+)$/m.exec(record)?.[1]
      if (!source) continue
      const file = files.get(source) ?? { lines: new Map<number, number>(), fnf: 0, fnh: 0 }
      files.set(source, file)
      for (const m of record.matchAll(/^DA:(\d+),(\d+)/gm)) {
        const line = Number(m[1])
        file.lines.set(line, Math.max(file.lines.get(line) ?? 0, Number(m[2])))
      }
      file.fnf = Math.max(file.fnf, Number(/^FNF:(\d+)$/m.exec(record)?.[1] ?? 0))
      file.fnh = Math.max(file.fnh, Number(/^FNH:(\d+)$/m.exec(record)?.[1] ?? 0))
    }
  let out = ''
  for (const [source, f] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const lines = [...f.lines].sort(([a], [b]) => a - b)
    const hit = lines.filter(([, n]) => n > 0).length
    out += `TN:\nSF:${source}\nFNF:${f.fnf}\nFNH:${f.fnh}\n`
    out += lines.map(([line, n]) => `DA:${line},${n}\n`).join('')
    out += `LF:${lines.length}\nLH:${hit}\nend_of_record\n`
  }
  return out
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const merged = args.includes('--merged')
  const report =
    args.find((a) => !a.startsWith('--')) ?? join(import.meta.dir, '..', 'coverage', 'lcov.info')
  const t = totals(readFileSync(report, 'utf8'))
  const bar = { lines: BAR.lines + (merged ? MERGED_MARGIN : 0), functions: BAR.functions }
  const pct = (n: number): string => `${(n * 100).toFixed(2)}%`
  console.log(
    `coverage${merged ? ' (merged)' : ''}: lines ${pct(t.lines)} (bar ${pct(bar.lines)}), functions ${pct(t.functions)} (bar ${pct(bar.functions)})`,
  )
  if (t.lines < bar.lines || t.functions < bar.functions) process.exit(1)
}
