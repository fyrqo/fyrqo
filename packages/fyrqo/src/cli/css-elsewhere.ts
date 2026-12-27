/**
 * The stylesheets of routes that a build leaves out: those of the project's other services, and its own that
 * `routes` excludes. Their modules are only read, not bundled: `css.missing` asks who loads the rules of a class.
 */
import { dirname } from 'node:path'
import { scanRoutes } from '#router/scan'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { cssSources, type ImportGraph, reachedCss } from './css-split.ts'
import { importsOf } from './module-imports.ts'
import { moduleResolver } from './module-resolver.ts'

/** A page route that is not in this build. */
export interface RouteElsewhere {
  /** The service that serves it, or `undefined` where none does. */
  service: string | undefined
  /** The modules it is made of, by their real paths. */
  modules: Set<string>
  /** The CSS files it loads. */
  sheets: string[]
}

const PACKAGE = /[\\/]node_modules[\\/]/
const MODULE = /\.[cm]?[jt]sx?$/

/** Adds what `roots` import to `graph`, module by module. A package's own modules are not followed. */
function read(
  graph: ImportGraph,
  roots: readonly string[],
  find: ReturnType<typeof moduleResolver>,
): void {
  const queue = [...roots]
  for (const file of queue) {
    if (graph.has(file) || !MODULE.test(file) || PACKAGE.test(file)) continue
    const next = importsOf(file)
      .filter((i) => i.runs)
      .flatMap((i) => find(i.from, dirname(file)) ?? [])
    graph.set(file, next)
    queue.push(...next)
  }
}

function modulesOf(graph: ImportGraph, roots: readonly string[]): Set<string> {
  const seen = new Set(roots)
  for (const file of seen) for (const next of graph.get(file) ?? []) seen.add(next)
  return seen
}

/** Whether the project has routes that `config`'s build leaves out. */
export const leavesRoutes = ({ service, services, backend }: ResolvedConfig): boolean =>
  backend.routes !== undefined || Object.keys(services).some((name) => name !== service?.name)

/** The page routes of the project that `config`'s build leaves out. `warn` hears of a service that cannot be read. */
export async function routesElsewhere(
  config: ResolvedConfig,
  warn: (message: string) => void,
  overrides: ConfigOverrides = {},
): Promise<RouteElsewhere[]> {
  const graph: ImportGraph = new Map()
  const find = moduleResolver({ root: config.root })
  const routesOf = async (c: ResolvedConfig, service: string | undefined, all = false) => {
    const scan = await scanRoutes(c.routesDir, {
      apiBase: c.api.base,
      ...(all ? {} : { routes: c.backend.routes }),
    })
    const { routes, everywhere } = cssSources(scan, c.routesDir)
    read(graph, [...everywhere, ...routes.flatMap((r) => r.files)], find)
    return routes.map(({ pattern, files }) => ({
      pattern,
      service,
      modules: modulesOf(graph, files),
      sheets: reachedCss(graph, [...everywhere, ...files]),
    }))
  }
  const found: RouteElsewhere[] = []
  const served = new Set((await routesOf(config, undefined)).map((r) => r.pattern))
  for (const name of Object.keys(config.services)) {
    if (name === config.service?.name) continue
    try {
      const other = await loadConfig(config.root, config.stage, overrides, name)
      const routes = await routesOf(other, name)
      if (other.routesDir === config.routesDir) for (const r of routes) served.add(r.pattern)
      found.push(...routes)
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      warn(`[fyrqo] css.missing: the styles of the service ${name} are not compared. ${why}`)
    }
  }
  const left = await routesOf(config, undefined, true)
  return [...found, ...left.filter((r) => !served.has(r.pattern))]
}
