import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildPath, fileFor, type RouteDef } from '@fyrqo/router'

interface ServerEntry {
  handler: (request: Request) => Promise<Response>
  routes: RouteDef[]
}

/**
 * Renders pages that `export const prerender = true` to HTML files in `clientDir`, next to the
 * other static files: `/about` → `about.html`. Hosts serve them without running the server;
 * the server still renders them if a host doesn't. Pages with `revalidate` are left to ISR.
 * Returns the URL paths written.
 */
export async function prerenderPages(
  serverEntry: string,
  clientDir: string,
  log: (message: string) => void,
): Promise<string[]> {
  const { handler, routes } = (await import(`${serverEntry}?t=${Date.now()}`)) as ServerEntry
  const paths: string[] = []
  for (const route of routes) {
    const page = route.page
    if (!page?.prerender) continue
    if (page.action) {
      log(
        `prerender: ${route.pattern} has an \`action\` (form posts need the server), so it isn't prerendered`,
      )
      continue
    }
    if (page.revalidate !== undefined) {
      log(`prerender: ${route.pattern} has \`revalidate\`, so it's regenerated at runtime instead`)
      continue
    }
    if (!route.pattern.includes('[')) paths.push(route.pattern)
    else if (page.entries)
      for (const p of await page.entries()) paths.push(buildPath(route.pattern, p))
    else log(`prerender: skipped ${route.pattern}: a dynamic page needs \`entries()\``)
  }
  for (const path of paths) {
    const res = await handler(
      new Request(`http://localhost${path}`, {
        headers: { accept: 'text/html', 'x-fyrqo-prerender': '1' },
      }),
    )
    if (res.status !== 200) throw new Error(`Prerendering ${path} returned ${res.status}`)
    const file = join(clientDir, fileFor(path))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, await res.text())
  }
  if (paths.length > 0) log(`prerendered ${paths.length} page${paths.length === 1 ? '' : 's'}`)
  return paths
}
