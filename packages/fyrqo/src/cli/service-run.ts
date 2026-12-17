/**
 * What the commands do with `services` (RFC 0031 §3): every service's config, the types `fyrqo sync` writes for all
 * of them (`.fyrqo/types/`), and the isolation check of a service's server build.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BuildMetafile } from 'bun'
import * as d from '#config/all-defaults'
import { realPath } from '#config/fs'
import { mergedRouteTypes, type ScanResult, scanRoutes, serviceEndpoints } from '#router/scan'
import { hooksModule, writeAppTypes, writeIfChanged } from './app-types.ts'
import { importReaches } from './boundary.ts'
import { channelFiles } from './build.ts'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { type CrateInfo, findCrates } from './crates.ts'
import { writeEnvTypes } from './env.ts'
import { jobFiles } from './jobs-build.ts'
import { writePluginTypes } from './plugins.ts'
import { writeRustTypes } from './rust.ts'
import { ownerOf, resolveService, type ServiceOwnership, within } from './services.ts'

/** The app's config and each service's, in the order of `services` (or of `names`). */
export async function loadServices(
  root: string,
  stage: ResolvedConfig['stage'],
  overrides: ConfigOverrides = {},
  names?: readonly string[],
): Promise<{ app: ResolvedConfig; services: ResolvedConfig[] }> {
  const app = await loadConfig(root, stage, overrides)
  const all = Object.keys(app.services)
  const wanted = names && names.length > 0 ? names : all
  const services: ResolvedConfig[] = []
  for (const name of wanted) services.push(await loadConfig(root, stage, overrides, name))
  return { app, services }
}

/** The name of a service's config (they all have one). */
const nameOf = (c: ResolvedConfig): string => c.service?.name ?? ''

/** A service's routes, as its build serves them. */
const scanOf = (c: ResolvedConfig): Promise<ScanResult> =>
  existsSync(c.routesDir)
    ? scanRoutes(c.routesDir, { apiBase: c.api.base, routes: c.backend.routes })
    : Promise.resolve({ routes: [], fallbacks: [], loading: [] })

/** The text of `types/services.d.ts`: each service's endpoints, for `createClient<Services['billing']>()`. */
export function servicesDts(
  outDir: string,
  services: readonly { name: string; scan: ScanResult }[],
): string {
  const entries = services.map(
    (s) => `    ${JSON.stringify(s.name)}: ServiceApi<${serviceEndpoints(s.scan, outDir, '    ')}>`,
  )
  return `// Written by fyrqo from the services' routes. Do not edit.
import type { ServiceApi } from 'fyrqo/client'

declare module 'fyrqo/client' {
  interface Services {
${entries.join('\n')}
  }
}
`
}

/**
 * The types of an app with services, in its work folder: `Services` (one entry per service), the routes of all of
 * them (an id two share takes the first one's types), every start file's plugins, and the data, security and
 * public variables of all. Each service's own build writes its own set in its work folder too.
 */
export async function writeServicesTypes(
  app: ResolvedConfig,
  services: readonly ResolvedConfig[],
): Promise<{ routes: number }> {
  const outDir = join(app.workDir, 'types')
  const scans = await Promise.all(services.map(scanOf))
  // Share declarations across the project without making one service link another's crate.
  const crates = new Map<string, CrateInfo>()
  for (const dir of new Set([app, ...services].map((s) => s.backend.crate))) {
    for (const crate of findCrates(app.root, dir)) crates.set(crate.dir, crate)
  }
  writeRustTypes(app.workDir, [...crates.values()])
  const hooks = services.map((s) => hooksModule(s.hooksFile)).find((f) => f !== undefined)
  const kvs = Object.assign({}, ...services.map((s) => s.app.data?.kvs ?? {}))
  const dbs = Object.assign({}, ...services.map((s) => s.app.data?.dbs ?? {}))
  writeAppTypes(app.workDir, { hooksFile: hooks, data: { kvs, dbs } }, [
    ...new Set(services.flatMap((s) => Object.keys(s.app.api?.security ?? {}))),
  ])
  writePluginTypes(
    app.workDir,
    app.root,
    services.flatMap((s) => s.plugins),
    services.flatMap((s) => (s.service ? [s.service.entry] : [])),
  )
  writeEnvTypes(app.workDir, {
    ...app.env,
    public: Object.assign({}, app.env.public, ...services.map((s) => s.env.public)),
  })
  if (app.routes.types) {
    const parts = services.map((s, i) => {
      const hooksFile = hooksModule(s.hooksFile)
      return {
        scan: scans[i] ?? { routes: [], fallbacks: [], loading: [] },
        options: {
          routesDir: s.routesDir,
          outDir,
          channels: channelFiles(s.channelsDir),
          jobs: jobFiles(s),
          ...(hooksFile ? { hooks: hooksFile } : {}),
        },
      }
    })
    writeIfChanged(join(outDir, 'routes.d.ts'), mergedRouteTypes(parts))
  }
  writeIfChanged(
    join(outDir, 'services.d.ts'),
    servicesDts(
      outDir,
      services.map((s, i) => ({
        name: nameOf(s),
        scan: scans[i] ?? { routes: [], fallbacks: [], loading: [] },
      })),
    ),
  )
  return { routes: scans.reduce((n, s) => n + s.routes.length, 0) }
}

/**
 * What each service owns, for the isolation check: its start file, routes, hooks, channels and jobs, and its
 * folder when it is its own (not the root or the app's `srcDir`, and holding no other service's).
 */
export function ownership(
  app: ResolvedConfig,
  services: readonly ResolvedConfig[],
): ServiceOwnership[] {
  const dirs = services.map((s) => s.service?.dir ?? '')
  return services.map((s) => {
    const own = s.service
    const dir = own?.dir ?? ''
    const shared =
      dir === app.root ||
      dir === app.srcDir ||
      dirs.some((other) => other !== dir && within(dir, other))
    const hooks = hooksModule(s.hooksFile)
    return {
      name: nameOf(s),
      dirs: [s.routesDir, s.channelsDir, s.jobsDir, ...(shared ? [] : [dir])].map(realPath),
      files: [own?.entry, hooks].flatMap((f) => (f ? [realPath(f)] : [])),
    }
  })
}

/**
 * Every service's ownership, for the build of one of them (`config` is that service's). A service whose start file
 * can't be read now (one being edited) owns its start file's folder: the others still build.
 */
export async function serviceOwners(config: ResolvedConfig): Promise<ServiceOwnership[]> {
  const app = await loadConfig(config.root, config.stage)
  const loaded: ResolvedConfig[] = []
  const unread: ServiceOwnership[] = []
  for (const name of Object.keys(app.services)) {
    try {
      loaded.push(await loadConfig(config.root, config.stage, {}, name))
    } catch {
      const own = resolveService(config.root, { services: app.services }, name)
      const shared = own.dir === app.root || own.dir === app.srcDir
      unread.push({ name, dirs: shared ? [] : [realPath(own.dir)], files: [realPath(own.entry)] })
    }
  }
  return [...ownership(app, loaded), ...unread]
}

/**
 * The isolation check (RFC 0031 §3): the modules of other services that the server build of `config`'s service
 * reaches, each with its import chain, from the modules its generated entry imports. Type-only imports are not in
 * the bundle, so they are never reported. `undefined` when there is nothing to say.
 */
export function isolationMessage(
  config: ResolvedConfig,
  metafile: BuildMetafile,
  entry: string,
  owners: readonly ServiceOwnership[],
): string | undefined {
  const self = nameOf(config)
  const cwd = process.cwd()
  const entryKey = Object.keys(metafile.inputs).find((k) => resolve(cwd, k) === entry)
  const firsts = (entryKey ? (metafile.inputs[entryKey]?.imports ?? []) : [])
    .filter((i) => !i.external)
    .map((i) => resolve(cwd, i.path))
  const reaches = importReaches(metafile, firsts, {
    root: config.root,
    cwd,
    label: self,
    why: (file) => {
      const owner = ownerOf(owners, realPath(file))
      return owner !== undefined && owner !== self ? `service ${owner}'s code` : undefined
    },
  })
  if (reaches.length === 0) return undefined
  return reaches
    .map(
      (r) => `services.${self} imports ${r.target}, ${r.why ?? 'another service'} (isolation):
    ${r.chain.join('\n    → ')}
  Import its types only (\`import type\`), move what both use into shared code, or call the service over HTTP (\`createClient<Services['…']>()\`).`,
    )
    .join('\n\n')
}

/** The OpenAPI documents of a service's siblings, from their last build (`.fyrqo/services/<name>/openapi.json`). */
export function siblingDocuments(
  config: Pick<ResolvedConfig, 'service' | 'services' | 'workDir'>,
): { name: string; doc: Record<string, unknown> }[] {
  const own = config.service
  if (!own) return []
  const out: { name: string; doc: Record<string, unknown> }[] = []
  for (const name of Object.keys(config.services)) {
    if (name === own.name) continue
    const file = join(config.workDir, '..', name, d.SERVICE_DOCUMENT_FILE)
    if (!existsSync(file)) continue
    const doc: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof doc === 'object' && doc !== null && !Array.isArray(doc))
      out.push({ name, doc: Object.fromEntries(Object.entries(doc)) })
  }
  return out
}
