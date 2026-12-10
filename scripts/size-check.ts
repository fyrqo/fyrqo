/**
 * Enforces framework size budgets (brotli). Fails CI when a change makes the client heavier.
 * The measurement and budgets live in `fyrqo/framework-sizes` (the website shows the same numbers).
 */
import { measureSizes } from '../packages/fyrqo/src/cli/framework-sizes.ts'

export { BUDGETS, measureSizes, type Size } from '../packages/fyrqo/src/cli/framework-sizes.ts'

if (import.meta.main) {
  const kb = (n: number): string => `${(n / 1024).toFixed(2)} KB`
  console.log(
    `${'bundle'.padEnd(12)}${'min'.padStart(10)}${'gzip'.padStart(10)}${'brotli'.padStart(10)}${'budget'.padStart(10)}`,
  )
  let failed = false
  for (const r of await measureSizes()) {
    const over = r.brotli > r.budget
    failed ||= over
    console.log(
      `${r.name.padEnd(12)}${kb(r.min).padStart(10)}${kb(r.gzip).padStart(10)}${kb(r.brotli).padStart(10)}${kb(r.budget).padStart(10)}${over ? '  ✗ over budget' : '  ✓'}`,
    )
  }
  if (failed) process.exit(1)
}
