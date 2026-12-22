import { relative } from 'node:path'
import { isPlainObject } from '#config/guards'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { budget, hostCapacity } from './resource-host.ts'
import { resourceArgs } from './resource-options.ts'

interface Setting {
  value: unknown
  source: string
}
type View = Record<string, Setting>
const hidden = '[redacted]'

/** Only schema-owned values go to stdout. Hooks, header values and credentials stay private. */
function visible(path: string, value: unknown): unknown {
  if (
    /^(resources\.|deploy\.(?:state|strategy|isolation|retain|readiness\.|drainTimeout)|server\.(?:workers|port|queue|reserve|limits\.)|backend\.runtime|css\.|budgets\.|i18n\.(?:locales|source|routing)$|portable$|sourcemap$)/.test(
      path,
    )
  )
    return value
  if (/^(?:backend\.routes|publicAssets)\.(?:include|exclude)$/.test(path)) return value
  if (/^og\.(?:mode|missing)$/.test(path)) return value
  if (path === 'plugins' && Array.isArray(value))
    return value.map((p) => (isPlainObject(p) ? p.name : 'plugin'))
  if (typeof value === 'boolean' || typeof value === 'number' || value === null) return value
  return hidden
}

function layer(out: View, input: object, source: string, base = '') {
  for (const [name, v] of Object.entries(input)) {
    if (
      !base &&
      ['services', 'defaultService', 'types', 'inherit', 'excludePlugins'].includes(name)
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
    else out[path] = { value: visible(path, v), source }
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
      plugins: config.plugins,
      adapter: config.adapter?.name,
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
  }
  out.outDir = { value: relative(config.root, config.outDir), source: 'workspace' }
  out.workDir = { value: relative(config.root, config.workDir), source: 'workspace' }
  return out
}

export async function configView(
  root: string,
  name: string | undefined,
  overrides: ConfigOverrides = {},
) {
  const origins: View = {}
  const config = await loadConfig(
    root,
    'production',
    { ...overrides, trace: (source, options) => layer(origins, options, source) },
    name,
  )
  layer(origins, { resources: resourceArgs([], process.env, name) }, 'environment')
  layer(origins, overrides, 'CLI')
  if (overrides.runtime || process.env.FYRQO_RUNTIME)
    origins['backend.runtime'] = {
      source: overrides.runtime ? 'CLI' : 'environment',
      value: config.backend.runtime,
    }
  if (origins['resources.workers']) origins['server.workers'] = origins['resources.workers']
  if (origins['resources.usage'] && config.resources?.usage !== 'inherit')
    origins['server.reserve'] = origins['resources.usage']
  return effective(config, origins)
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
  const workspace = await loadConfig(root)
  const requested = names.length ? names : Object.keys(workspace.services)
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
    } else views[key] = await configView(root, name, overrides)
  }
  const [a, b] = Object.values(views)
  if (operation === 'diff' && a && b) {
    for (const k of Object.keys(a))
      if (JSON.stringify(a[k]) === JSON.stringify(b[k])) {
        delete a[k]
        delete b[k]
      }
  }
  console.log(
    JSON.stringify(operation === 'resources' ? resources : views, null, json ? undefined : 2),
  )
}
