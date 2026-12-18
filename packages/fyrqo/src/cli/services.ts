/**
 * Services (RFC 0031 §3, RFC 0019 §3): several APIs in one repository. Each is a start file that default-exports
 * `defineService()`, listed in `services` of the config with its port, host, TLS, runtime, route lists and
 * environment. A service is built as an app of its own: its config is the app's, with the start file's values over
 * it and the config's entry over both, in its own output (`dist/<name>`) and work folder (`.fyrqo/services/<name>`).
 * Without `services` none of this runs.
 */
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { assertValid, type Spec } from '#config'
import * as d from '#config/all-defaults'
import { isRecord } from '#config/guards'
import type { FyrqoConfig } from './config.ts'
import { freshModule } from './fresh.ts'
import { configSpec } from './schema.ts'
import type { Isolation, ServiceConfig, ServiceOptions } from './service-types.ts'

export {
  defineService,
  type Isolation,
  type ServiceConfig,
  type ServiceOptions,
} from './service-types.ts'

/** The keys of `AppOnly`, for the start file's check. */
const APP_ONLY = new Set<string>([
  'services',
  'isolation',
  'dev',
  'types',
  'srcDir',
  'routesDir',
  'channelsDir',
  'hooksFile',
  'outDir',
  'workDir',
  'port',
  'portAttempts',
])

/** What a start file may hold: the config's options but the repository's, with its own folders. */
function serviceFileSpec(): Spec {
  const keys = configSpec.type === 'object' ? configSpec.keys : {}
  const own = Object.fromEntries(Object.entries(keys).filter(([k]) => !APP_ONLY.has(k)))
  const routes = keys.routes
  const path = (doc: string): Spec => ({ type: 'string', doc })
  return {
    type: 'object',
    keys: {
      ...own,
      routes: {
        type: 'union',
        of: [
          path('Its routes folder, from the start file.'),
          ...(routes?.type === 'object'
            ? [{ ...routes, keys: { ...routes.keys, dir: path('Its routes folder.') } }]
            : []),
        ],
      },
      hooks: path('Its hooks module, from the start file.'),
      channels: path('Its realtime channels folder, from the start file.'),
    },
  }
}

/** A service as the build has it: the config's entry, resolved. */
export interface ResolvedService {
  name: string
  /** The start file (absolute). */
  entry: string
  /** The start file's folder (absolute): the service's `srcDir`. */
  dir: string
  hosts: string[]
  isolation: Isolation
  /** `port` of its entry, when set. */
  port?: number
}

/** A service name is a folder and a URL segment: letters, digits, `-` and `_`. */
const NAME = /^[A-Za-z0-9][\w-]*$/

/** The names in `services`, checked: each a folder and URL segment, each with a start file. */
export function serviceNames(root: string, services: FyrqoConfig['services']): string[] {
  const names = Object.keys(services ?? {})
  for (const name of names) {
    if (!NAME.test(name))
      throw new Error(
        `[fyrqo] services: "${name}" is a folder and a URL segment: letters, digits, "-" and "_".`,
      )
    const entry = services?.[name]?.entry ?? ''
    if (!existsSync(resolve(root, entry)))
      throw new Error(`[fyrqo] services.${name}.entry: ${entry} does not exist.`)
  }
  return names
}

/** The service `name` of the config, or a message naming the ones it has. */
export function serviceEntry(config: FyrqoConfig, name: string): ServiceConfig {
  const entry =
    config.services && Object.hasOwn(config.services, name) ? config.services[name] : undefined
  if (entry) return entry
  const names = Object.keys(config.services ?? {})
  throw new Error(
    names.length > 0
      ? `[fyrqo] No service "${name}": the config has ${names.join(', ')}.`
      : `[fyrqo] No service "${name}": the config has no \`services\`.`,
  )
}

/** `services.<name>` and the start file, resolved. */
export function resolveService(root: string, config: FyrqoConfig, name: string): ResolvedService {
  const entry = serviceEntry(config, name)
  const file = resolve(root, entry.entry)
  return {
    name,
    entry: file,
    dir: dirname(file),
    hosts: entry.hosts ?? [],
    isolation: entry.isolation ?? config.isolation ?? d.SERVICE_ISOLATION,
    ...(entry.port === undefined ? {} : { port: entry.port }),
  }
}

/** Reads a start file: its default export, which `defineService()` made. */
export async function readServiceFile(file: string): Promise<ServiceOptions> {
  const mod: unknown = await import(freshModule(file))
  const value: unknown = isRecord(mod) ? mod.default : undefined
  if (!isRecord(value))
    throw new Error(
      `[fyrqo] ${file}: a service's start file default-exports defineService({ … }) from 'fyrqo/server'.`,
    )
  assertValid(value, serviceFileSpec(), relative(process.cwd(), file) || file)
  return value
}

/** Two option groups, one level deep: the second's keys over the first's. */
function over<T extends object>(a: T | undefined, b: T | undefined): T | undefined {
  return a && b ? { ...a, ...b } : (b ?? a)
}

/** A path in the start file's folder, as the config takes it from `srcDir` (no extension for the hooks module). */
function inService(dir: string, value: string, strip = false): string {
  const to = resolve(dir, value)
  const rel = relative(dir, strip ? to.replace(/\.[cm]?[jt]sx?$/, '') : to)
  return rel === '' ? '.' : rel
}

/**
 * The config one service is built with: the app's, the start file's values over it (one level deep for option
 * groups, its plugins after the app's), the config entry's over both. Its sources are the start file's folder, its
 * output `dist/<name>`, its work folder `.fyrqo/services/<name>`.
 */
export function serviceConfig(
  root: string,
  app: FyrqoConfig,
  service: ResolvedService,
  file: ServiceOptions,
): FyrqoConfig {
  const entry = serviceEntry(app, service.name)
  const {
    services: _services,
    isolation: _isolation,
    dev: _dev,
    routesDir: _routesDir,
    channelsDir: _channelsDir,
    hooksFile: _hooksFile,
    ...base
  } = app
  const { routes, hooks, channels, jobs, plugins, ...own } = file
  const { dir: routesDir, ...routesOptions } =
    typeof routes === 'string' ? { dir: routes } : (routes ?? {})
  const srcDir = relative(root, service.dir) || '.'
  const server = {
    ...over(base.server, own.server),
    ...(entry.port === undefined ? {} : { port: entry.port }),
    ...(entry.host === undefined ? {} : { host: entry.host }),
    ...(entry.tls === undefined ? {} : { tls: entry.tls }),
  }
  const crate = own.backend?.crate
  const backend = {
    ...over(base.backend, own.backend),
    // Its crate is a folder of the service, as its routes are: from the start file.
    ...(crate === undefined ? {} : { crate: relative(root, resolve(service.dir, crate)) || '.' }),
    ...(entry.runtime === undefined ? {} : { runtime: entry.runtime }),
    ...(entry.routes === undefined ? {} : { routes: entry.routes }),
  }
  const env = over(over(base.env, own.env), entry.env)
  const app_ = over(base.app, own.app)
  const api = over(base.api, own.api)
  const rules = over(base.rules, own.rules)
  const headers = over(base.headers, own.headers)
  const security = over(base.security, own.security)
  const data = over(base.data, own.data)
  const realtime = over(base.realtime, own.realtime)
  const routesConfig = over(base.routes, routesOptions)
  const jobsConfig = over(base.jobs, jobs)
  return {
    ...base,
    ...own,
    plugins: [...(base.plugins ?? []), ...(plugins ?? [])],
    server,
    backend,
    ...(env ? { env } : {}),
    ...(app_ ? { app: app_ } : {}),
    ...(api ? { api } : {}),
    ...(rules ? { rules } : {}),
    ...(headers ? { headers } : {}),
    ...(security ? { security } : {}),
    ...(data ? { data } : {}),
    ...(realtime ? { realtime } : {}),
    ...(routesConfig ? { routes: routesConfig } : {}),
    ...(jobsConfig
      ? { jobs: { ...jobsConfig, dir: inService(service.dir, jobs?.dir ?? d.JOBS_DIR) } }
      : {}),
    srcDir,
    routesDir: inService(service.dir, routesDir ?? d.ROUTES_DIR),
    hooksFile: inService(service.dir, hooks ?? d.HOOKS_FILE, true),
    channelsDir: inService(service.dir, channels ?? d.CHANNELS_DIR),
    outDir: join(base.outDir ?? d.OUT_DIR, service.name),
    workDir: join(base.workDir ?? d.WORK_DIR, d.SERVICES_WORK_DIR, service.name),
  }
}

/**
 * What a service owns, for the isolation check: its start file, routes, hooks, channels and jobs, and its folder
 * when that is its own (not the app's `srcDir`, and holding no other service). Everything else is shared code.
 */
export interface ServiceOwnership {
  name: string
  dirs: string[]
  files: string[]
}

/** Whether `file` is inside `dir` (or is it). */
export const within = (dir: string, file: string): boolean => {
  const rel = relative(dir, file)
  return rel === '' || !(rel.startsWith('..') || isAbsolute(rel))
}

/** The service that owns `file`, among `owners`, or `undefined` for shared code. */
export function ownerOf(owners: readonly ServiceOwnership[], file: string): string | undefined {
  let best: { name: string; depth: number } | undefined
  for (const o of owners) {
    if (o.files.includes(file)) return o.name
    for (const dir of o.dirs)
      if (within(dir, file) && (!best || dir.length > best.depth))
        best = { name: o.name, depth: dir.length }
  }
  return best?.name
}
