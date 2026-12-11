import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { routesRs, routeTypes, scanRoutes } from '#router/scan'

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

/** Writes a file unless it already has this content, so the TS server only re-checks on change. */
export function writeIfChanged(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
  return true
}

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
  srcDir: string,
  channels: { name: string; file: string }[],
  rust = false,
): Promise<{ routes: number; written: boolean }> {
  const routesDir = join(srcDir, 'routes')
  const outDir = join(workDir, 'types')
  const scan = existsSync(routesDir)
    ? await scanRoutes(routesDir)
    : { routes: [], fallbacks: [], loading: [] }
  const text = routeTypes(scan, { routesDir, outDir, channels })
  if (rust) writeIfChanged(join(workDir, 'rust', 'routes.rs'), routesRs(scan))
  return { routes: scan.routes.length, written: writeIfChanged(join(outDir, 'routes.d.ts'), text) }
}
