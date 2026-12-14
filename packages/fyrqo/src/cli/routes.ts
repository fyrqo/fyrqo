import { readEnv } from '#config'
import { ENV_ROUTES_EXCLUDE, ENV_ROUTES_INCLUDE } from '#config/defaults'
import { deployLists, describeLists, type RouteLists, routeKept, unmatched } from '#config/paths'
import { scanRoutes } from '#router/scan'

/** One route as `fyrqo routes` shows it. */
export interface RouteLine {
  pattern: string
  kind: 'page' | 'endpoint' | 'page + endpoint'
  served: boolean
}

/** Every route the app has, and whether `backend.routes`, narrowed by the deploy-time lists, serves it. */
export async function routeReport(
  routesDir: string,
  lists: RouteLists | undefined,
  apiBase?: string,
): Promise<{ routes: RouteLine[]; unmatched: string[] }> {
  const { routes } = await scanRoutes(routesDir, { apiBase })
  const deployed = deployLists(readEnv(ENV_ROUTES_INCLUDE), readEnv(ENV_ROUTES_EXCLUDE))
  const lines = routes
    .map(
      (r): RouteLine => ({
        pattern: r.pattern,
        kind: r.page && r.endpoint ? 'page + endpoint' : r.page ? 'page' : 'endpoint',
        served: routeKept(lists, r.pattern) && routeKept(deployed, r.pattern),
      }),
    )
    .sort((a, b) => a.pattern.localeCompare(b.pattern))
  return {
    routes: lines,
    unmatched: unmatched(
      lists,
      routes.map((r) => r.pattern),
    ),
  }
}

/** `fyrqo routes`: the table, then what the lists are and what they match nothing of. */
export function formatRouteReport(
  report: { routes: RouteLine[]; unmatched: string[] },
  lists: RouteLists | undefined,
): string {
  const width = Math.max(5, ...report.routes.map((r) => r.pattern.length))
  const rows = report.routes.map(
    (r) =>
      `${r.served ? '✓' : '·'} ${r.pattern.padEnd(width)}  ${r.kind}${r.served ? '' : '  (left out)'}`,
  )
  const served = report.routes.filter((r) => r.served).length
  return [
    ...rows,
    '',
    `${served} of ${report.routes.length} routes served${lists ? ` (backend.routes: ${describeLists(lists)})` : ''}`,
    ...report.unmatched.map((p) => `! "${p}" matches no route`),
  ].join('\n')
}
