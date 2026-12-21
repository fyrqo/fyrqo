import type { BuildResult } from './build.ts'
import type { Budgets } from './config.ts'
import type { LoadingReport } from './loading-report.ts'

/** Whole-route limits are conservative. Phase limits need actual HTML, never a guessed render of a handler. */
export function checkPageBudgets(
  budgets: Budgets,
  sizes: BuildResult['routeSizes'],
  report?: LoadingReport,
) {
  if (budgets.pageJs === undefined && !budgets.routes) return
  const errors: string[] = []
  function check(path: string, metric: string, bytes: number, limit: number | undefined) {
    if (limit !== undefined && bytes > limit * 1024)
      errors.push(`${path} ${metric} ${(bytes / 1024).toFixed(2)} KiB > budget ${limit} KiB`)
  }
  for (const [pattern, route] of Object.entries(sizes ?? {})) {
    if (pattern === '*') continue
    check(pattern, 'pageJs', route.brotli, budgets.routes?.[pattern]?.pageJs ?? budgets.pageJs)
  }
  const measured = new Set<string>()
  for (const doc of report?.documents ?? []) {
    if (!doc.pattern) continue
    const limits = budgets.routes?.[doc.pattern]
    const profile = report?.profiles[doc.profile]
    if (!limits || !profile) continue
    measured.add(doc.pattern)
    check(doc.path, 'initial', doc.visit.initialBrotli, limits.initial)
    check(doc.path, 'deferred', profile.idle.brotli + profile.visible.brotli, limits.deferred)
    check(doc.path, 'interaction', profile.interaction.brotli, limits.interaction)
    check(doc.path, 'dynamic', profile.dynamic.brotli, limits.dynamic)
  }
  for (const [pattern, limits] of Object.entries(budgets.routes ?? {})) {
    if (!pattern.startsWith('/') || !sizes?.[pattern]) {
      errors.push(
        `No page matches budgets.routes[${JSON.stringify(pattern)}]. Use the route pattern from the build report.`,
      )
      continue
    }
    const css = report?.css?.brotli
    check(pattern, 'css', (css?.shared ?? 0) + (css?.routes[pattern] ?? 0), limits.css)
    if (
      !measured.has(pattern) &&
      [limits.initial, limits.deferred, limits.interaction, limits.dynamic].some(
        (v) => v !== undefined,
      )
    )
      errors.push(
        `${pattern} has no prerendered HTML to measure loading phases. Set pageJs for a server-rendered route.`,
      )
  }
  if (errors.length) throw new Error(`Size budget exceeded:\n  ${errors.join('\n  ')}`)
}
