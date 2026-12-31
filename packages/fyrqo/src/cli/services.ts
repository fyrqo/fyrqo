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
import type { AdapterContext, FyrqoConfig } from './config.ts'
import { type AppForm, formOf, noService } from './forms.ts'
import { freshModule } from './fresh.ts'
import { configSpec } from './schema.ts'
import {
  inheritedOptions,
  overlay,
  type PluginSelection,
  selectPlugins,
} from './service-options.ts'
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
  'forms',
  'defaultService',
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
  /** Optional start file (absolute). */
  entry?: string
  /** The start file's folder (absolute): the service's `srcDir`. */
  dir: string
  /** The form it is, of an app with `forms`. */
  form?: AppForm
  /** What it takes of the project's plugins, its start file's, its own and its form's. */
  pluginSelection?: PluginSelection[]
  hosts: string[]
  isolation: Isolation
  /** `port` of its entry, when set. */
  port?: number
  /** Whether its adapter is its own (the start file's or the entry's), not the project's. */
  ownAdapter: boolean
}

/**
 * What an adapter is told of the service it builds for. `claim` takes a name or folder of the host for it. When another
 * service of the run (`taken`) has it, the build stops: the second deployment would replace the first.
 */
export function serviceContext(
  service: ResolvedService | undefined,
  taken: Map<string, string>,
): Pick<AdapterContext, 'service' | 'claim'> {
  if (!service) return {}
  const claim = (what: string, hint: string): void => {
    const first = taken.get(what) ?? service.name
    if (first !== service.name)
      throw new Error(
        `[fyrqo] services.${first} and services.${service.name} both take ${what}: the second would replace the first. ${hint}`,
      )
    taken.set(what, service.name)
  }
  return { service, claim }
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
    const entry = services?.[name]?.entry
    if (entry === undefined) continue
    if (services?.[name]?.srcDir !== undefined)
      throw new Error(
        `[fyrqo] services.${name}: set either entry or srcDir, the start file already sets the source folder.`,
      )
    if (!entry || !existsSync(resolve(root, entry)))
      throw new Error(`[fyrqo] services.${name}.entry: ${entry} does not exist.`)
  }
  return names
}

/** The service `name` of the config, or a message naming the ones it has. */
export function serviceEntry(config: FyrqoConfig, name: string): ServiceConfig {
  const entry =
    config.services && Object.hasOwn(config.services, name) ? config.services[name] : undefined
  if (entry) return entry
  throw noService(config.services, name)
}

/** `services.<name>` and the start file, resolved. */
export function resolveService(root: string, config: FyrqoConfig, name: string): ResolvedService {
  const entry = serviceEntry(config, name)
  const file = entry.entry ? resolve(root, entry.entry) : undefined
  const form = formOf(entry)
  return {
    name,
    ...(form ? { form } : {}),
    ...(file ? { entry: file } : {}),
    dir: file ? dirname(file) : resolve(root, entry.srcDir ?? config.srcDir ?? d.SRC_DIR),
    hosts: [...(entry.hosts ?? [])],
    isolation: entry.isolation ?? config.isolation ?? d.SERVICE_ISOLATION,
    ...(entry.port === undefined ? {} : { port: entry.port }),
    ownAdapter: false,
  }
}

/** Reads a start file: its default export, which `defineService()` made. */
export async function readServiceFile(
  file: string,
  prepare = freshModule,
): Promise<ServiceOptions> {
  const mod: unknown = await import(prepare(file))
  const value: unknown = isRecord(mod) ? mod.default : undefined
  if (!isRecord(value))
    throw new Error(
      `[fyrqo] ${file}: a service's start file default-exports defineService({ … }) from 'fyrqo/server'.`,
    )
  assertValid(value, serviceFileSpec(), relative(process.cwd(), file) || file)
  return value
}

/** A path in the start file's folder, as the config takes it from `srcDir` (no extension for the hooks module). */
function inService(dir: string, value: string, strip = false): string {
  const to = resolve(dir, value)
  const rel = relative(dir, strip ? to.replace(/\.[cm]?[jt]sx?$/, '') : to)
  return rel === '' ? '.' : rel
}

function applyLocale(config: FyrqoConfig, service: ResolvedService, i18n: ServiceConfig['i18n']) {
  if (i18n === false) delete config.i18n
  else if (i18n) {
    const source = i18n.source ?? config.i18n?.source
    const locales = i18n.locales ?? config.i18n?.locales
    if (!source || !locales)
      throw new Error('i18n requires source and locales on the app or at the root')
    config.i18n = overlay(
      { i18n: config.i18n ?? { source, locales } },
      { i18n: { ...i18n, source, locales } },
    ).i18n ?? { source, locales }
  }
  // Two named apps sharing a source tree can publish different languages and routes.
  // Never let a parallel merge obsolete a sibling's translations. The forms of one app have one set.
  const folder = service.form ? service.form.app : service.name
  if (config.i18n && folder && !service.entry && (!i18n || i18n.dir === undefined)) {
    config.i18n = { ...config.i18n, dir: join(config.i18n.dir ?? d.I18N_DIR, folder) }
  }
}

function checkAliases(named: ServiceConfig) {
  const { port, host, tls, runtime, system, routes, backend, server } = named
  if (routes && backend?.routes) throw new Error('Set routes or backend.routes once per named app')
  if (runtime !== undefined && backend?.runtime !== undefined)
    throw new Error('Set runtime or backend.runtime once per named app')
  if (system !== undefined && backend?.system !== undefined)
    throw new Error('Set system or backend.system once per named app')
  for (const [key, value] of Object.entries({ port, host, tls })) {
    if (value !== undefined && server && Object.hasOwn(server, key))
      throw new Error(`Set ${key} or server.${key} once per named app`)
  }
}

/** Root defaults, optional start file, named block. Every target has its own outputs. */
export function serviceConfig(
  root: string,
  app: FyrqoConfig,
  service: ResolvedService,
  file: ServiceOptions,
  trace?: (source: string, settings: object) => void,
): FyrqoConfig {
  const entry = serviceEntry(app, service.name)
  const base = inheritedOptions(app, entry)
  const {
    inherit: _inherit,
    excludePlugins,
    entry: _entry,
    hosts: _hosts,
    into: _into,
    isolation: _local,
    port,
    host,
    tls,
    runtime,
    system,
    routes: filter,
    i18n,
    ...named
  } = entry
  const { routes, hooks, channels, ...start } = file
  const { dir, ...typed } = typeof routes === 'string' ? { dir: routes } : (routes ?? {})
  checkAliases(entry)
  const first = overlay(base, { ...start, routes: typed })
  const local = overlay(named, {
    backend: {
      ...(runtime ? { runtime } : {}),
      ...(system ? { system } : {}),
      ...(filter ? { routes: filter } : {}),
    },
    server: {
      ...(port === undefined ? {} : { port }),
      ...(host === undefined ? {} : { host }),
      ...(tls === undefined ? {} : { tls }),
    },
  })
  if (local.server?.port !== undefined || local.server?.host !== undefined) {
    if (local.server.listen !== undefined)
      throw new Error('Set server.listen or port/host once per named app')
    if (first.server) delete first.server.listen
  }
  trace?.('project', base)
  trace?.('start file', file)
  const { form } = service
  const own = [...(form?.app ? ['services', form.app] : []), 'forms', form?.name]
  trace?.(form ? own.join('.') : `services.${service.name}`, {
    ...local,
    ...(i18n !== undefined ? { i18n } : {}),
    plugins: form?.plugins.length ? [...(named.plugins ?? []), ...form.plugins] : named.plugins,
  })
  const { plugins, selection } = selectPlugins(
    entry.inherit !== false && entry.inherit?.plugins !== false,
    base.plugins,
    file.plugins,
    named.plugins,
    excludePlugins,
    form?.plugins,
  )
  // A plugin it leaves out takes its key in the inherited rules along.
  const taken = new Set(plugins.map((p) => p.name))
  for (const { name } of [...(app.plugins ?? []), ...(file.plugins ?? [])])
    if (!taken.has(name)) for (const rules of Object.values(first.rules ?? {})) delete rules[name]
  const config = overlay(first, local)
  // A form can leave out one that its app lists, whose rules are the app's own.
  for (const { name } of named.plugins ?? [])
    if (!taken.has(name)) for (const rules of Object.values(config.rules ?? {})) delete rules[name]
  service.ownAdapter = config.adapter !== undefined && config.adapter !== app.adapter
  config.plugins = plugins
  service.pluginSelection = selection
  applyLocale(config, service, i18n)
  const crate = start.backend?.crate
  const shared = service.dir === resolve(root, base.srcDir ?? d.SRC_DIR)
  return {
    ...config,
    backend: {
      ...config.backend,
      ...(crate !== undefined && !named.backend?.crate
        ? { crate: relative(root, resolve(service.dir, crate)) || '.' }
        : {}),
    },
    srcDir: relative(root, service.dir) || '.',
    routesDir: inService(
      service.dir,
      named.routesDir ?? dir ?? (shared ? base.routesDir : undefined) ?? d.ROUTES_DIR,
    ),
    hooksFile: inService(
      service.dir,
      named.hooksFile ?? hooks ?? (shared ? base.hooksFile : undefined) ?? d.HOOKS_FILE,
      true,
    ),
    channelsDir: inService(
      service.dir,
      named.channelsDir ?? channels ?? (shared ? base.channelsDir : undefined) ?? d.CHANNELS_DIR,
    ),
    ...(config.jobs
      ? {
          jobs: {
            ...config.jobs,
            dir: inService(
              service.dir,
              named.jobs?.dir ??
                file.jobs?.dir ??
                (shared ? base.jobs?.dir : undefined) ??
                d.JOBS_DIR,
            ),
          },
        }
      : {}),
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
  let best: { name: string | undefined; depth: number } | undefined
  for (const o of owners) {
    const depth = o.files.includes(file)
      ? Infinity
      : o.dirs.reduce((max, dir) => (dir.length > max && within(dir, file) ? dir.length : max), -1)
    if (depth < 0) continue
    if (!best || depth > best.depth) best = { name: o.name, depth }
    else if (depth === best.depth && best.name !== o.name) best.name = undefined
  }
  return best?.name
}

/** With no arguments, a configured default wins. CI and piped commands keep the workspace behavior. */
export function chooseApps(
  services: NonNullable<FyrqoConfig['services']>,
  preferred: string | undefined,
  ask: ((question: string) => string | null) | undefined = process.stdin.isTTY &&
  process.stdout.isTTY &&
  !process.env.CI
    ? prompt
    : undefined,
): string[] | undefined {
  if (preferred) return [preferred]
  const names = Object.keys(services)
  if (names.length < 2 || !ask) return []
  const menu = names.map((name, i) => `  ${i + 1}. ${name}`).join('\n')
  for (;;) {
    const input = ask(`Choose an app\n${menu}\n  0. All apps\nName or number [1]`)
    if (input === null) return undefined
    const value = input.trim()
    if (names.includes(value)) return [value]
    if (value === '0' || value === '*') return []
    const picked = names[value ? Number(value) - 1 : 0]
    if (picked) return [picked]
  }
}

/** Run at most `limit` app jobs. Let in-flight work settle before propagating a failure. */
export async function runApps<T>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('--parallel needs a positive whole number')
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      const item = items[index]
      if (item === undefined) continue
      try {
        await run(item, index)
      } catch (error) {
        next = items.length
        throw error
      }
    }
  }
  if (limit === 1) return worker()
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(items.length, limit) }, worker),
  )
  for (const r of results) if (r.status === 'rejected') throw r.reason
}
