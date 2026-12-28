import { isAbsolute, relative } from 'node:path'
import { isPlainObject } from '#config/guards'
import type { Plugin } from '#server'
import { builtinOptions, pluginNames } from './builtins.ts'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { appNames } from './forms.ts'
import { budget, hostCapacity } from './resource-host.ts'
import { resourceArgs } from './resource-options.ts'

interface Setting {
  value: unknown
  source: string
}
type View = Record<string, Setting>
const hidden = '[redacted]'

/** Folders, names and words of a fixed list. Another text may be an address, a header value or a credential. */
const PLAIN =
  /^(?:stage|plugins|adapter|isolation|assetsPrefix|(?:src|routes|channels|jobs|public|out|work)Dir|hooksFile|serverOnly\.dirs|app\.(?:lang|dir|trailingSlash)|backend\.crate|images\.(?:cacheDir|formats|loader|prefix|priority|sizes)|preferences\.(?:cookie|storageKey)|routes\.(?:checkIds|invalidSearch)|rust\.(?:binary|genDir|targetDir)|server\.(?:health|metrics)\.(?:path|readyPath))$/

/** Only schema-owned values go to stdout. Hooks, header values and credentials stay private. */
function visible(path: string, value: unknown): unknown {
  if (PLAIN.test(path)) return value
  if (
    /^(resources\.|deploy\.(?:state|strategy|isolation|retain|readiness\.|drainTimeout)|server\.(?:workers|port|queue|reserve|limits\.)|backend\.runtime|css\.|budgets\.|i18n\.(?:locales|source|routing)$|portable$|sourcemap$)/.test(
      path,
    )
  )
    return value
  if (/^(?:backend\.routes|publicAssets)\.(?:include|exclude)$/.test(path)) return value
  if (/^og\.(?:mode|missing)$/.test(path)) return value
  if (typeof value === 'boolean' || typeof value === 'number' || value === null) return value
  if (Array.isArray(value) && value.every((v) => typeof v === 'number')) return value
  return isPlainObject(value) && Object.keys(value).length === 0 ? value : hidden
}

function layer(out: View, input: object, source: string, base = '') {
  for (const [name, v] of Object.entries(input)) {
    if (
      !base &&
      ['services', 'forms', 'defaultService', 'types', 'inherit', 'excludePlugins'].includes(name)
    )
      continue
    if (v === undefined) continue
    const path = base ? `${base}.${name}` : name
    if (
      isPlainObject(v) &&
      !/^(env|headers|security|rules|adapter|clients|data|api|app\.session|server\.tls|tls|server\.telemetry)(\.|$)/.test(
        path,
      )
    )
      layer(out, v, source, path)
    else out[path] = { value: v, source }
  }
}

function effective(config: ResolvedConfig, origins: View) {
  const out: View = {}
  layer(
    out,
    {
      ...config,
      publicAssets: config.publicAssets && {
        include: config.publicAssets.include,
        exclude: config.publicAssets.exclude,
      },
      plugins: pluginNames(config.plugins),
      adapter: config.adapter?.name,
      // As `backend.routes` and the app's name have it.
      app: { ...config.app, routes: undefined },
      env: { ...config.env, service: undefined },
      root: undefined,
      workDir: undefined,
      outDir: undefined,
      service: undefined,
      oldKeys: undefined,
      services: undefined,
      dev: undefined,
    },
    'framework',
  )
  for (const [key, field] of Object.entries(out)) {
    field.source = origins[key]?.source ?? field.source
    const { value } = field
    if (typeof value === 'string' && isAbsolute(value) && /(?:Dir|File)$/.test(key))
      field.value = relative(config.root, value) || '.'
  }
  out.outDir = { value: relative(config.root, config.outDir), source: 'workspace' }
  out.workDir = { value: relative(config.root, config.workDir), source: 'workspace' }
  return out
}

/** The settings of an app as they are. `shown` keeps the private ones off the terminal. */
async function settingsOf(root: string, name: string | undefined, overrides: ConfigOverrides) {
  const origins: View = {}
  const written: [source: string, settings: { plugins?: readonly Plugin[] }][] = []
  const trace = (source: string, settings: object): void => void written.push([source, settings])
  const config = await loadConfig(root, 'production', { ...overrides, trace }, name)
  const listed = new Set(pluginNames(config.plugins))
  for (const [source, settings] of written) {
    layer(origins, settings, source)
    // The options of a built-in plugin are at the keys that it stands for.
    const plugins = settings.plugins?.filter((p) => listed.has(p.name)) ?? []
    layer(origins, builtinOptions(plugins), source)
  }
  layer(origins, { resources: resourceArgs([], process.env, name) }, 'environment')
  layer(origins, overrides, 'CLI')
  if (overrides.runtime || process.env.FYRQO_RUNTIME)
    origins['backend.runtime'] = {
      source: overrides.runtime ? 'CLI' : 'environment',
      value: config.backend.runtime,
    }
  if (overrides.system) origins['backend.system'] = { source: 'CLI', value: config.backend.system }
  if (origins['resources.workers']) origins['server.workers'] = origins['resources.workers']
  if (origins['resources.usage'] && config.resources?.usage !== 'inherit')
    origins['server.reserve'] = origins['resources.usage']
  return effective(config, origins)
}

const shown = (view: View): View =>
  Object.fromEntries(
    Object.entries(view).map(([path, s]) => [path, { ...s, value: visible(path, s.value) }]),
  )

export const configView = async (
  root: string,
  name: string | undefined,
  overrides: ConfigOverrides = {},
): Promise<View> => shown(await settingsOf(root, name, overrides))

/** A setting's value as text: a function or an expression by its source, since each app reads the config anew. */
const textOf = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'function' || v instanceof RegExp ? String(v) : v,
  ) ?? ''

/** What two apps have that is not the same. Of a private value it says only that. */
function differences(first: View, second: View): View[] {
  const views = [shown(first), shown(second)]
  for (const [path, a] of Object.entries(first)) {
    const b = second[path]
    if (!b) continue
    const same = textOf(a.value) === textOf(b.value)
    for (const view of views) {
      if (same && a.source === b.source) delete view[path]
      else if (!same && view[path]?.value === hidden) view[path].value = 'differs'
    }
  }
  return views
}

export async function inspectCommand(
  root: string,
  operation: string,
  names: string[],
  overrides: ConfigOverrides,
  json: boolean,
) {
  if (!['show', 'diff', 'resources'].includes(operation))
    throw new Error('Use config show [names] or config diff <first> <second>')
  if (operation === 'diff' && names.length !== 2)
    throw new Error('config diff needs two service names')
  const { services } = await loadConfig(root)
  const requested = names.length ? appNames(services, names) : Object.keys(services)
  const selected = requested.length ? requested : [undefined]
  const views: Record<string, View> = Object.create(null)
  const resources: Record<string, unknown> = Object.create(null)
  for (const name of selected) {
    const key = name ?? 'app'
    if (operation === 'resources') {
      const config = await loadConfig(root, 'production', overrides, name)
      const requested = config.resources ?? {}
      const host = hostCapacity(root)
      resources[key] = {
        requested,
        host,
        allocation: budget(requested, host),
        workers: config.server.workers,
        reserve: config.server.reserve,
        buildJobs: { rust: config.rust.jobs, images: config.images.jobs },
      }
    } else views[key] = await settingsOf(root, name, overrides)
  }
  const [a, b] = Object.values(views)
  const pair = operation === 'diff' && a && b ? differences(a, b) : []
  for (const [i, [key, view]] of Object.entries(views).entries())
    views[key] = pair[i] ?? shown(view)
  console.log(
    JSON.stringify(operation === 'resources' ? resources : views, null, json ? undefined : 2),
  )
}
