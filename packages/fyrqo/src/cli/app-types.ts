import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { writeIfChanged } from '#config/fs'
import { routesRs, routeTypes, scanRoutes } from '#router/scan'

export { writeIfChanged }

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'svg']

/**
 * `.fyrqo/types/assets.d.ts`: what a source file may import besides code. CSS is imported for its
 * side effect (`import './app.css'`); TypeScript 6 checks such imports, so it needs a declaration.
 * An image import is the `ImageSource` the build measured (`fyrqo/image`).
 */
export const ASSETS_DTS = `// Written by fyrqo build/dev/sync. Do not edit.
declare module '*.css' {}
${IMAGE_EXTENSIONS.map(
  (ext) => `declare module '*.${ext}' {
  const image: import('fyrqo/image').ImageSource
  export default image
}
`,
).join('')}`

/** Writes the app's generated declarations that do not depend on Rust or OpenAPI. */
export function writeAppTypes(workDir: string): void {
  writeIfChanged(join(workDir, 'types', 'assets.d.ts'), ASSETS_DTS)
}

/**
 * `types/routes.d.ts` in the work folder: route ids, params, and the modules `PageProps<'/x'>` reads its
 * types from. Rewritten only when route files or channels are added, removed or renamed. With
 * `rust` (the app has a crate), `rust/routes.rs` too, for `fyrqo::routes!()`.
 */
export async function writeRouteTypes(
  workDir: string,
  routesDir: string,
  channels: { name: string; file: string }[],
  rust = false,
  apiBase?: string,
  jobs: { name: string; file: string }[] = [],
): Promise<{ routes: number; written: boolean }> {
  const outDir = join(workDir, 'types')
  const scan = existsSync(routesDir)
    ? await scanRoutes(routesDir, { apiBase })
    : { routes: [], fallbacks: [], loading: [] }
  const text = routeTypes(scan, { routesDir, outDir, channels, jobs })
  if (rust) writeIfChanged(join(workDir, 'rust', 'routes.rs'), routesRs(scan))
  return { routes: scan.routes.length, written: writeIfChanged(join(outDir, 'routes.d.ts'), text) }
}
