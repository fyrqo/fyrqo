/**
 * What the commands do with `services` (RFC 0031 §3): every service's config, the types `fyrqo sync` writes for all
 * of them (`.fyrqo/types/`), and the isolation check of a service's server build.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildMetafile } from 'bun'
import * as d from '#config/all-defaults'
import { realPath } from '#config/fs'
import { mergedRouteTypes, type ScanResult, scanRoutes, serviceEndpoints } from '#router/scan'
import { hooksModule, writeAppTypes, writeChannelChecks, writeIfChanged } from './app-types.ts'
import { writeBindingTypes } from './bindings.ts'
import { importReaches, importsOf } from './boundary.ts'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { type CrateInfo, findCrates } from './crates.ts'
import { writeElementTypes } from './element-types.ts'
import { writeEnvTypes } from './env.ts'
import { formNames, pluginPaths } from './forms.ts'
import { localeTypes } from './i18n/index.ts'
import { jobFiles } from './jobs-build.ts'
import { mayExport } from './module-exports.ts'
import { servedChannels } from './modules.ts'
import { dataForTypes } from './native-data.ts'
import { writePluginTypes } from './plugins.ts'
import { writeRustTypes } from './rust.ts'
import { rustApiFiles } from './rust-api.ts'
import { writeProjects } from './service-projects.ts'
import {
  ownerOf,
  type ResolvedService,
  resolveService,
  type ServiceOwnership,
  within,
} from './services.ts'

// Full builds already know all custom folders. Keep these boundaries for the lifetime of that resolution.
const boundaries = new WeakMap<ResolvedService, ServiceOwnership[]>()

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
  if (services.length) {
    const owners = ownership(app, services)
    for (const { service } of services) if (service) boundaries.set(service, owners)
  }
  return { app, services }
}

/** The name of a service's config (they all have one). */
const nameOf = (c: ResolvedConfig): string => c.service?.name ?? ''

/** A service's routes, as its build serves them. */
const scanOf = (c: ResolvedConfig): Promise<ScanResult> =>
  scanRoutes(c.routesDir, {
    apiBase: c.api.base,
    routes: c.backend.routes,
    endpoints: rustApiFiles(c),
  })

/** Where a service that answers without routes is told about: what Fyrqo can't see, and how its callers get types. */
const UNSEEN = 'https://www.fyrqo.com/docs/existing-api#types-for-its-callers'

/**
 * The text of `types/services.d.ts`: each service's endpoints, for `createClient<Services['billing']>()`. `unseen`:
 * its hooks answer for an API that Fyrqo can't see, so its entry is empty.
 */
export function servicesDts(
  outDir: string,
  services: readonly { name: string; scan: ScanResult; unseen?: boolean }[],
): string {
  const entries = services.map(
    (s) =>
      `${s.unseen ? `    /** Empty: src/hooks.ts answers, and no route says what. Types for its callers: ${UNSEEN} */\n` : ''}    ${JSON.stringify(s.name)}: ServiceApi<${serviceEndpoints(s.scan, outDir, '    ')}>`,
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

/** Whether requests are answered in the hooks of a service alone: an API that no route shows. */
function answersUnseen(target: ResolvedConfig, scan: ScanResult | undefined): boolean {
  const hooks = hooksModule(target.hooksFile)
  if (!hooks || !scan || scan.routes.length > 0) return false
  return mayExport(hooks, ['handle']).length > 0
}

/** What `writeServicesTypes` wrote, and what `fyrqo sync` has to say about it. */
export interface ServicesTypes {
  routes: number
  notes: string[]
}

/**
 * The types of an app with services, in its work folder: `Services` (one entry per service), the routes of all of
 * them (shared ids belong to the service projects), every start file's plugins, and the data, security and
 * public variables of all. Each service's own build writes its own set in its work folder too. `retry`: look again at
 * the endpoints whose declarations could not be written.
 */
export async function writeServicesTypes(
  app: ResolvedConfig,
  services: readonly ResolvedConfig[],
  workspace = true,
  retry = false,
): Promise<ServicesTypes> {
  const scans = await Promise.all(services.map(scanOf))
  for (const [i, target] of services.entries()) {
    const scan = scans[i]
    if (scan) writeRegistry(target, [target], [scan])
    writeBindingTypes(target)
    if (target.i18n)
      writeIfChanged(join(target.workDir, 'types', 'i18n.d.ts'), localeTypes(target.i18n))
  }
  if (workspace) writeRegistry(app, services, scans)
  const notes = services.flatMap((target, i) =>
    answersUnseen(target, scans[i])
      ? [
          `${nameOf(target)}: its hooks answer and it has no routes, so Services['${nameOf(target)}'] is empty and its client knows no paths: ${UNSEEN}`,
        ]
      : [],
  )
  const parts = services.flatMap((target, i) => {
    const scan = scans[i]
    return scan ? [{ target, scan }] : []
  })
  notes.push(...(await writeProjects(app, parts, ownership(app, services), retry)))
  return { routes: scans.reduce((n, s) => n + s.routes.length, 0), notes }
}

function writeRegistry(
  app: ResolvedConfig,
  services: readonly ResolvedConfig[],
  scans: ScanResult[],
) {
  writeElementTypes(app, services)
  const outDir = join(app.workDir, 'types')
  // Share declarations across the project without making one service link another's crate.
  const crates = new Map<string, CrateInfo>()
  for (const dir of new Set([app, ...services].map((s) => s.backend.crate))) {
    for (const crate of findCrates(app.root, dir)) crates.set(crate.dir, crate)
  }
  writeRustTypes(app.workDir, [...crates.values()])
  const hookFiles = new Set(services.flatMap((s) => hooksModule(s.hooksFile) ?? []))
  const hooks = hookFiles.size === 1 ? [...hookFiles][0] : undefined
  const data = services.map(dataForTypes)
  const kvs = Object.assign({}, ...data.map((options) => options?.kvs ?? {}))
  const dbs = Object.assign({}, ...data.map((options) => options?.dbs ?? {}))
  writeAppTypes(app.workDir, { hooksFile: hooks, data: { kvs, dbs } }, [
    ...new Set(services.flatMap((s) => Object.keys(s.app.api?.security ?? {}))),
  ])
  writePluginTypes(
    app.workDir,
    app.root,
    services.flatMap((s) => s.plugins),
    services.flatMap((s) => (s.service?.entry ? [s.service.entry] : [])),
    // The forms of an app share its list.
    [
      ...new Map(
        services
          .flatMap((s) => (s.service ? pluginPaths(s.service) : []))
          .map((path) => [path?.join('/'), path]),
      ).values(),
    ],
    app.service?.pluginSelection,
  )
  writeEnvTypes(
    app.workDir,
    {
      ...app.env,
      public: Object.assign({}, app.env.public, ...services.map((s) => s.env.public)),
    },
    formNames(app),
  )
  if (app.routes.types) {
    const parts = services.map((s, i) => {
      const hooksFile = hooksModule(s.hooksFile)
      return {
        scan: scans[i] ?? { routes: [], fallbacks: [], loading: [] },
        options: {
          routesDir: s.routesDir,
          outDir,
          channels: servedChannels(s),
          jobs: jobFiles(s),
          ...(hooksFile ? { hooks: hooksFile } : {}),
        },
      }
    })
    writeIfChanged(join(outDir, 'routes.d.ts'), mergedRouteTypes(parts))
    writeChannelChecks(
      outDir,
      parts.flatMap((p) => p.options.channels),
    )
  }
  if (!app.service)
    writeIfChanged(
      join(outDir, 'services.d.ts'),
      servicesDts(
        outDir,
        services.map((s, i) => ({
          name: nameOf(s),
          scan: scans[i] ?? { routes: [], fallbacks: [], loading: [] },
          unseen: answersUnseen(s, scans[i]),
        })),
      ),
    )
}

/**
 * What each service owns, for the isolation check: its start file, routes, hooks, channels and jobs, and its
 * folder when it is its own (not the root or the app's `srcDir`, and holding no other service's).
 */
export function ownership(
  app: ResolvedConfig,
  services: readonly ResolvedConfig[],
): ServiceOwnership[] {
  const entries = Object.keys(app.services).map((name) =>
    resolveService(app.root, { services: app.services, srcDir: app.srcDir }, name),
  )
  return entries.map((own) => {
    const dir = own.dir
    const target = services.find((s) => s.service?.name === own.name)
    const shared =
      dir === app.root ||
      dir === app.srcDir ||
      entries.some((other) => other.name !== own.name && within(dir, other.dir))
    const hooks = hooksModule(target?.hooksFile ?? join(dir, d.HOOKS_FILE))
    const dirs = target
      ? [target.routesDir, target.channelsDir, target.jobsDir]
      : [d.ROUTES_DIR, d.CHANNELS_DIR, d.JOBS_DIR].map((path) => join(dir, path))
    if (!shared) dirs.push(dir)
    return {
      name: own.name,
      dirs: dirs.map(realPath),
      files: [...(own.entry ? [own.entry] : []), ...(hooks ? [hooks] : [])].map(realPath),
    }
  })
}

/** Unselected siblings contribute their declared entry paths without running application code. */
export async function serviceOwners(config: ResolvedConfig): Promise<ServiceOwnership[]> {
  const known = config.service && boundaries.get(config.service)
  return known ?? ownership(await loadConfig(config.root, config.stage), [config])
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
  const reaches = importReaches(metafile, importsOf(metafile, entry), {
    root: config.root,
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
