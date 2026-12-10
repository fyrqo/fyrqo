/**
 * The coverage bar across the shipped packages, weighted by size, from `coverage/lcov.info`.
 * It is a ratchet: today's level (83% of lines), raised as tests are added; the goal is 90%. Bun's own `coverageThreshold` applies to every single file,
 * which would fail on code the e2e and parity suites cover rather than unit tests.
 *
 *   bun test packages scripts --coverage --coverage-reporter=lcov && bun scripts/coverage-check.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const BAR = { lines: 0.83, functions: 0.85 }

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

if (import.meta.main) {
  const t = totals(readFileSync(join(import.meta.dir, '..', 'coverage', 'lcov.info'), 'utf8'))
  const pct = (n: number): string => `${(n * 100).toFixed(2)}%`
  console.log(
    `coverage: lines ${pct(t.lines)} (bar ${pct(BAR.lines)}), functions ${pct(t.functions)} (bar ${pct(BAR.functions)})`,
  )
  if (t.lines < BAR.lines || t.functions < BAR.functions) process.exit(1)
}
