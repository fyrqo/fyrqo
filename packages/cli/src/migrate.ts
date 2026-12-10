/**
 * `fyrqo migrate typed-routes`: rewrites hand-written page and layout props in route files,
 * `PageProps<ReturnType<typeof loader>>` and `PageProps<Awaited<ReturnType<typeof loader>>>`,
 * to the route-id form `PageProps<'/blog/[slug]'>` (RFC 0004), which infers the same data.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { routeFileId } from '@fyrqo/compiler'

/** `X<ReturnType<typeof loader>>` or `X<Awaited<ReturnType<typeof loader>>>`, for X = PageProps or LayoutProps. */
const HAND_TYPED =
  /\b(PageProps|LayoutProps)<\s*(?:Awaited<\s*ReturnType<\s*typeof\s+loader\s*>\s*>|ReturnType<\s*typeof\s+loader\s*>)\s*>/g

/** The new text of a route file, or `undefined` if nothing changes. */
export function migrateRouteFile(
  source: string,
  id: string,
  kind: 'page' | 'layout',
): string | undefined {
  const name = kind === 'page' ? 'PageProps' : 'LayoutProps'
  const out = source.replace(HAND_TYPED, (m, found: string) =>
    found === name ? `${name}<'${id}'>` : m,
  )
  return out === source ? undefined : out
}

/** Rewrites every `+page`/`+layout` file under `srcDir/routes`; returns the changed files. */
export async function migrateTypedRoutes(root: string, srcDir: string): Promise<string[]> {
  const routesDir = join(srcDir, 'routes')
  if (!existsSync(routesDir)) return []
  const changed: string[] = []
  for await (const f of new Bun.Glob('**/+{page,layout}.{tsx,ts,jsx,js}').scan({
    cwd: routesDir,
  })) {
    const file = join(routesDir, f)
    const route = routeFileId(routesDir, file)
    if (!route || route.kind === 'server') continue
    const next = migrateRouteFile(readFileSync(file, 'utf8'), route.id, route.kind)
    if (next === undefined) continue
    writeFileSync(file, next)
    changed.push(relative(root, file).split('\\').join('/'))
  }
  return changed.sort()
}
