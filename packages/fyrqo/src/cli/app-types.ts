import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeIfChanged } from '#config/fs'
import {
  channelChecks,
  importPath,
  routesRs,
  routeTypes,
  type ScanResult,
  scanRoutes,
} from '#router/scan'
import type { DataConfig } from './native-data.ts'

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

/** What `types/data.d.ts` is written from: the hooks module (with its extension), if any, and the `data` options. */
export interface DataTypesInput {
  hooksFile: string | undefined
  data: DataConfig | undefined
}

/** What `writeRouteTypes` reads besides the routes. */
export interface RouteTypeSources {
  /** `src/channels/<name>.ts`. */
  channels?: { name: string; file: string }[]
  /** The app has a crate: `rust/routes.rs` too, for `fyrqo::routes!()`. */
  rust?: boolean
  apiBase?: string | undefined
  endpoints?: ReadonlyMap<string, string> | undefined
  /** `src/jobs/<name>.ts`. */
  jobs?: { name: string; file: string }[]
  /** `hooksFile` without its extension: the `.ts` or `.js` found, whose `before` hooks type `ctx.locals`. */
  hooksFile?: string
}

/** The driver of a store as a type: a built-in one by its name, another one (made in Rust) is any. */
const driverType = (o: { driver?: unknown } | undefined): string =>
  typeof o?.driver === 'string' ? JSON.stringify(o.driver) : 'unknown'

const storeTypes = (stores: Record<string, { driver?: unknown }> | undefined): string =>
  `{${Object.entries(stores ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, o]) => ` ${JSON.stringify(name)}: ${driverType(o)};`)
    .join('')} }`

/**
 * The text of `types/data.d.ts`: `drivers` of the hooks module, and the `data` options' databases and named stores with
 * their drivers, so `ctx.db` has the methods of the app's driver and `ctx.kvs.cache` is known. Module contents are
 * reached through `typeof import()`: editing a driver never rewrites the file.
 */
export function dataTypes(outDir: string, input: DataTypesInput): string {
  const hooks = input.hooksFile
    ? `    hooks: typeof import(${JSON.stringify(importPath(outDir, input.hooksFile))})\n`
    : ''
  return `// Written by fyrqo from src/hooks.ts and the data options. Do not edit.
export {}

declare module 'fyrqo/router' {
  interface DataRegistry {
${hooks}    db: ${driverType(input.data?.db)}
    kvs: ${storeTypes(input.data?.kvs)}
    dbs: ${storeTypes(input.data?.dbs)}
  }
}
`
}

/**
 * The text of `types/security.d.ts`: the scheme names of `api.security`, so `route({ security })` takes only them.
 * Without any, nothing is named and any string goes.
 */
export function securityTypes(schemes: readonly string[]): string {
  const keys = [...schemes].sort().map((n) => `    ${JSON.stringify(n)}: true\n`)
  return `// Written by fyrqo from api.security. Do not edit.
export {}

declare module 'fyrqo/openapi' {
  interface ApiSecuritySchemes {
${keys.join('')}  }
}
`
}

/**
 * Writes the app's generated declarations that do not depend on Rust or OpenAPI. `schemes`: the names of
 * `api.security`. Without a `document`, the types an earlier build made from one go: nothing would renew them.
 */
export function writeAppTypes(
  workDir: string,
  data?: DataTypesInput,
  schemes: readonly string[] = [],
  document = true,
): void {
  if (!document) rmSync(join(workDir, 'types', 'api.d.ts'), { force: true })
  writeIfChanged(join(workDir, 'types', 'assets.d.ts'), ASSETS_DTS)
  writeIfChanged(join(workDir, 'types', 'security.d.ts'), securityTypes(schemes))
  if (data) {
    const outDir = join(workDir, 'types')
    writeIfChanged(join(outDir, 'data.d.ts'), dataTypes(outDir, data))
  }
}

/** The hooks module of the app (`src/hooks.ts`, `.js`, or what `hooksFile` names), with its extension. */
export const hooksModule = (hooksFile: string): string | undefined =>
  ['.ts', '.js'].map((ext) => hooksFile + ext).find((f) => existsSync(f))

/** `types/channels.ts`: each channel's module compared with its contract. It goes with the last channel. */
export function writeChannelChecks(
  outDir: string,
  channels: readonly { name: string; file: string }[],
): void {
  const file = join(outDir, 'channels.ts')
  const text = channelChecks(outDir, [...new Set(channels.map((c) => c.file))])
  if (text) writeIfChanged(file, text)
  else rmSync(file, { force: true })
}

/**
 * `types/routes.d.ts` in the work folder: route ids, params, and the modules `PageProps<'/x'>` reads its
 * types from. Rewritten only when route files, channels, jobs or the hooks file are added, removed or renamed.
 */
export async function writeRouteTypes(
  workDir: string,
  routesDir: string,
  sources: RouteTypeSources = {},
): Promise<{ routes: number; written: boolean }> {
  const outDir = join(workDir, 'types')
  const { scan, text } = await routeTypesText(outDir, routesDir, sources)
  if (sources.rust) writeIfChanged(join(workDir, 'rust', 'routes.rs'), routesRs(scan))
  writeChannelChecks(outDir, sources.channels ?? [])
  return { routes: scan.routes.length, written: writeIfChanged(join(outDir, 'routes.d.ts'), text) }
}

/** What `routes.d.ts` in the folder `outDir` has to say. */
export async function routeTypesText(
  outDir: string,
  routesDir: string,
  sources: RouteTypeSources,
): Promise<{ scan: ScanResult; text: string }> {
  const scan = await scanRoutes(routesDir, {
    apiBase: sources.apiBase,
    endpoints: sources.endpoints,
  })
  const hooks = sources.hooksFile ? hooksModule(sources.hooksFile) : undefined
  const text = routeTypes(scan, {
    routesDir,
    outDir,
    channels: sources.channels ?? [],
    jobs: sources.jobs ?? [],
    ...(hooks ? { hooks } : {}),
  })
  return { scan, text }
}
