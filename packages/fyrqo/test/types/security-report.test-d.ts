// Type tests of change reports in `fyrqo/server` (RFC 0018, RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { SecurityReport, SecurityReporter } from 'fyrqo/server'

expectTypeOf<SecurityReporter>().toEqualTypeOf<(report: SecurityReport) => unknown>()
expectTypeOf<SecurityReport>().toEqualTypeOf<{
  build: string
  route: string
  path: string
  at: string
  scripts: { hash?: string; src?: string; integrity?: string }[]
  headers: { name: string; expected?: string; actual?: string }[]
}>()

/** What an app writes in `src/hooks.ts`: sync or async, its value unused. */
export const securityReport: SecurityReporter = async (report) => {
  await Promise.resolve([...report.scripts.map((s) => s.src ?? s.hash), report.headers.length])
}
// @ts-expect-error a reporter takes the report, not a string
export const wrong: SecurityReporter = (report: string) => report
