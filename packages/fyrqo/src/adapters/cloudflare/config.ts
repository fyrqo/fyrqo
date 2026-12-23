/**
 * The app's Wrangler config and the one Fyrqo generates from it (RFC 0003 §1). The app owns its
 * `wrangler.jsonc` (bindings, vars, routes…); Fyrqo owns what only the build knows (`main`, the
 * assets directory, the compatibility settings its output needs) and flattens one environment.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { appName, serviceName } from '#adapters/utils/names'
import { CHANNEL_PREFIX } from '#config/defaults'
import {
  CLOUDFLARE_ASSETS_BINDING,
  CLOUDFLARE_CHANNELS_BINDING,
  CLOUDFLARE_CHANNELS_CLASS,
  CLOUDFLARE_COMPATIBILITY_DATE,
  CLOUDFLARE_COMPATIBILITY_FLAGS,
  CLOUDFLARE_CONFIG_FILES,
  CLOUDFLARE_HTML_HANDLING,
  CLOUDFLARE_NOT_FOUND_HANDLING,
  CLOUDFLARE_ROUTE_RULE_LENGTH,
  CLOUDFLARE_ROUTE_RULES_MAX,
} from '#config/defaults-hosts'
import { isRecord, records } from '#config/guards'
import type { TrailingSlash } from '#config/paths'

/** A Wrangler config as plain data (`wrangler.json`, `.jsonc` or `.toml`). */
export type WranglerConfig = Record<string, unknown>

/** An error in the app's Wrangler config: the message names the file and the key. */
export class WranglerConfigError extends Error {
  override name = 'WranglerConfigError'
}

/** The app's Wrangler config file: `explicit` (relative to `root`), else the first of `CLOUDFLARE_CONFIG_FILES`. */
export function findConfigFile(root: string, explicit?: string): string | undefined {
  if (explicit) {
    const file = isAbsolute(explicit) ? explicit : join(root, explicit)
    if (!existsSync(file))
      throw new WranglerConfigError(`fyrqo/adapters/cloudflare: config file ${explicit} not found`)
    return file
  }
  return CLOUDFLARE_CONFIG_FILES.map((f) => join(root, f)).find((f) => existsSync(f))
}

/** Parses a Wrangler config: TOML by extension, else JSON with comments and trailing commas. */
export function parseConfig(text: string, file: string): WranglerConfig {
  let parsed: unknown
  try {
    parsed = file.endsWith('.toml') ? Bun.TOML.parse(text) : Bun.JSONC.parse(text)
  } catch (e) {
    throw new WranglerConfigError(
      `${basename(file)}: ${e instanceof Error ? e.message : String(e)}`,
    )
  }
  if (!isRecord(parsed)) throw new WranglerConfigError(`${basename(file)}: expected an object`)
  return parsed
}

/**
 * Keys a named environment inherits from the top level when it does not set them (Wrangler 4's
 * "inheritable keys"). Every other key is either top-level only (below) or, like bindings and
 * `vars`, belongs to the environment alone: a staging Worker must never get production's KV by
 * accident, so unknown keys are not inherited either.
 */
const INHERITABLE = new Set([
  'access',
  'account_id',
  'assets',
  'base_dir',
  'build',
  'cache',
  'compatibility_date',
  'compatibility_flags',
  'compliance_region',
  'exports',
  'find_additional_modules',
  'first_party_worker',
  'jsx_factory',
  'jsx_fragment',
  'keep_names',
  'limits',
  'logfwdr',
  'logpush',
  'main',
  'migrations',
  'minify',
  'no_bundle',
  'observability',
  'placement',
  'preserve_file_names',
  'preview_urls',
  'previews',
  'python_modules',
  'route',
  'routes',
  'rules',
  'triggers',
  'tsconfig',
  'upload_source_maps',
  'usage_model',
  'workers_dev',
])

/** Keys that only exist at the top level; environments never override them. */
const TOP_LEVEL_ONLY = new Set([
  '$schema',
  'alias',
  'data_blobs',
  'dependencies_instrumentation',
  'dev',
  'keep_vars',
  'legacy_env',
  'pages_build_output_dir',
  'send_metrics',
  'site',
  'text_blobs',
  'wasm_modules',
])

/**
 * The config for one environment, as Wrangler resolves it: the environment's own keys, inheritable
 * keys from the top level, top-level-only keys, and the name `<name>-<env>` unless the environment
 * names itself (or `legacy_env: false`). Without `env`, the top level minus `env`.
 */
export function flattenEnv(
  raw: WranglerConfig,
  env?: string,
  source = 'wrangler config',
): { config: WranglerConfig; notes: string[] } {
  const { env: envs, ...top } = raw
  if (!env) return { config: top, notes: [] }
  const named = isRecord(envs) ? envs[env] : undefined
  if (!isRecord(named)) {
    const known = isRecord(envs) ? Object.keys(envs) : []
    throw new WranglerConfigError(
      `${source}: no environment "${env}" (env.${env})${known.length ? `; it has: ${known.join(', ')}` : ''}`,
    )
  }
  const notes: string[] = []
  const config: WranglerConfig = {}
  for (const [key, value] of Object.entries(top)) {
    if (TOP_LEVEL_ONLY.has(key) || (INHERITABLE.has(key) && !(key in named))) config[key] = value
    else if (!INHERITABLE.has(key) && !(key in named) && key !== 'name')
      notes.push(`"${key}" is set at the top level but not in env.${env}, so ${env} has none`)
  }
  for (const [key, value] of Object.entries(named))
    if (!TOP_LEVEL_ONLY.has(key)) config[key] = value
  if (!('name' in named) && typeof top.name === 'string')
    config.name = top.legacy_env === false ? top.name : `${top.name}-${env}`
  return { config, notes }
}

/** What Fyrqo owns in the generated config. */
export interface OwnedConfig {
  target: 'workers' | 'pages'
  /** Workers: the Worker module, relative to the generated file. */
  main?: string
  /** Workers: the static assets directory, relative to the generated file. */
  assetsDirectory?: string
  /** Workers: `assets.run_worker_first` unless the app sets it. */
  runWorkerFirst?: boolean | string[]
  /** Used when the app's config has no `name`. */
  name: string
  /** Default `CLOUDFLARE_COMPATIBILITY_DATE`. */
  compatibilityDate?: string
  /** Default `CLOUDFLARE_COMPATIBILITY_FLAGS`. */
  compatibilityFlags?: readonly string[]
  /** `app.trailingSlash`: the static files follow it as far as `assets.html_handling` can (not `ignore`). */
  trailingSlash?: TrailingSlash
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Merges the app's config (one environment, already flattened) with what Fyrqo owns, following
 * the ownership table of RFC 0003 §1. Returns build notes; throws on keys the app may not set.
 */
export function mergeWranglerConfig(
  app: WranglerConfig,
  owned: OwnedConfig,
  source = 'wrangler config',
): { config: WranglerConfig; notes: string[] } {
  const notes: string[] = []
  const fail = (message: string): never => {
    throw new WranglerConfigError(`${source}: ${message}`)
  }
  const { $schema: _schema, env: _env, ...rest } = app
  if ('main' in rest)
    fail(
      '"main" is written by Fyrqo (the Worker it builds); remove it, and put queue, cron and Durable Object code in the Worker module (src/worker.ts, or the adapter\'s `worker`)',
    )
  if ('pages_build_output_dir' in rest)
    fail(
      '"pages_build_output_dir" is written by Fyrqo; remove it (and use cloudflareAdapter({ target: \'pages\' }) for Pages)',
    )
  const appAssets = rest.assets
  if (appAssets !== undefined && !isRecord(appAssets)) fail('"assets" must be an object')
  const assets = isRecord(appAssets) ? appAssets : {}
  if ('directory' in assets)
    fail('"assets.directory" is written by Fyrqo (the build\'s static files); remove it')

  const ours = owned.compatibilityDate ?? CLOUDFLARE_COMPATIBILITY_DATE
  let date = ours
  if (rest.compatibility_date !== undefined) {
    if (typeof rest.compatibility_date !== 'string' || !DATE.test(rest.compatibility_date))
      fail('"compatibility_date" must be a date like "2026-12-01"')
    const theirs = rest.compatibility_date as string
    if (theirs >= ours) date = theirs
    else
      notes.push(
        `compatibility_date ${theirs} raised to ${ours}, the date this Fyrqo release is tested at`,
      )
  }
  const appFlags = rest.compatibility_flags ?? []
  if (!Array.isArray(appFlags) || !appFlags.every((f) => typeof f === 'string'))
    fail('"compatibility_flags" must be a list of strings')
  const flags = [...(appFlags as string[])]
  for (const f of owned.compatibilityFlags ?? CLOUDFLARE_COMPATIBILITY_FLAGS)
    if (!flags.includes(f)) flags.push(f)

  const {
    name,
    compatibility_date: _date,
    compatibility_flags: _flags,
    assets: _assets,
    ...passthrough
  } = rest
  const head: WranglerConfig = { name: typeof name === 'string' ? name : owned.name }
  if (owned.target === 'pages') {
    return {
      config: {
        ...head,
        pages_build_output_dir: '.',
        compatibility_date: date,
        compatibility_flags: flags,
        ...(appAssets === undefined ? {} : { assets: appAssets }),
        ...passthrough,
      },
      notes,
    }
  }
  const runWorkerFirst = assets.run_worker_first ?? owned.runWorkerFirst ?? false
  if (Array.isArray(runWorkerFirst) && runWorkerFirst.length > CLOUDFLARE_ROUTE_RULES_MAX)
    fail(
      `"assets.run_worker_first" has ${runWorkerFirst.length} patterns; Cloudflare allows ${CLOUDFLARE_ROUTE_RULES_MAX}`,
    )
  if (assets.not_found_handling !== undefined && assets.not_found_handling !== 'none')
    notes.push(
      `assets.not_found_handling "${String(assets.not_found_handling)}" replaced by "none": a missing file must reach the Worker, which renders +404`,
    )
  return {
    config: {
      ...head,
      main: owned.main,
      compatibility_date: date,
      compatibility_flags: flags,
      assets: {
        ...assets,
        directory: owned.assetsDirectory,
        binding: assets.binding ?? CLOUDFLARE_ASSETS_BINDING,
        run_worker_first: runWorkerFirst,
        // Cloudflare's names: `always` is `force-trailing-slash`. No mode serves both URLs, so `ignore` keeps the
        // default, `/about/` to `/about`.
        html_handling:
          assets.html_handling ??
          (owned.trailingSlash === 'always' ? 'force-trailing-slash' : CLOUDFLARE_HTML_HANDLING),
        not_found_handling: CLOUDFLARE_NOT_FOUND_HANDLING,
      },
      ...passthrough,
    },
    notes,
  }
}

/**
 * Adds the channels Durable Object (RFC 0003 §6): the `FYRQO_CHANNELS` binding to class
 * `FyrqoChannels`, declared with `exports` (SQLite storage), or, when the app still uses
 * `migrations` (the two can't be mixed), with one more migration. An app that binds it itself
 * keeps its own declaration.
 */
export function addChannelsObject(config: WranglerConfig): {
  config: WranglerConfig
  notes: string[]
} {
  const notes: string[] = []
  const out: WranglerConfig = { ...config }
  const dos = isRecord(config.durable_objects) ? config.durable_objects : {}
  const bindings = Array.isArray(dos.bindings) ? (dos.bindings as unknown[]) : []
  const named = bindings.find((b) => isRecord(b) && b.name === CLOUDFLARE_CHANNELS_BINDING) as
    | Record<string, unknown>
    | undefined
  if (named && named.class_name !== CLOUDFLARE_CHANNELS_CLASS)
    throw new WranglerConfigError(
      `durable_objects binding "${CLOUDFLARE_CHANNELS_BINDING}" is Fyrqo's (channels, class ${CLOUDFLARE_CHANNELS_CLASS}); rename yours, or use cloudflareAdapter({ realtime: 'isolate' })`,
    )
  if (!named)
    out.durable_objects = {
      ...dos,
      bindings: [
        ...bindings,
        { name: CLOUDFLARE_CHANNELS_BINDING, class_name: CLOUDFLARE_CHANNELS_CLASS },
      ],
    }
  const migrations = Array.isArray(config.migrations) ? (config.migrations as unknown[]) : []
  const declared = (key: string) =>
    migrations.some(
      (m) =>
        isRecord(m) &&
        Array.isArray(m[key]) &&
        (m[key] as unknown[]).includes(CLOUDFLARE_CHANNELS_CLASS),
    )
  if (migrations.length > 0) {
    if (!declared('new_sqlite_classes') && !declared('new_classes')) {
      out.migrations = [
        ...migrations,
        { tag: 'fyrqo-channels-v1', new_sqlite_classes: [CLOUDFLARE_CHANNELS_CLASS] },
      ]
      notes.push(
        `migration "fyrqo-channels-v1" added for ${CLOUDFLARE_CHANNELS_CLASS} (channels); Cloudflare applies each tag once`,
      )
    }
  } else {
    const exports = isRecord(config.exports) ? config.exports : {}
    if (!(CLOUDFLARE_CHANNELS_CLASS in exports))
      out.exports = {
        ...exports,
        [CLOUDFLARE_CHANNELS_CLASS]: { type: 'durable-object', storage: 'sqlite' },
      }
  }
  return { config: out, notes }
}

/**
 * Paths in the app's config are relative to its file; the generated one lives elsewhere. Rewrites
 * the path-valued keys Wrangler reads on deploy so they still point at the same files.
 */
export function rebasePaths(config: WranglerConfig, from: string, to: string): WranglerConfig {
  const move = (p: unknown): unknown =>
    typeof p === 'string' && !isAbsolute(p) ? relative(to, resolve(from, p)) || '.' : p
  const out: WranglerConfig = { ...config }
  for (const key of ['tsconfig', 'base_dir']) if (out[key] !== undefined) out[key] = move(out[key])
  if (Array.isArray(out.d1_databases))
    out.d1_databases = out.d1_databases.map((d) =>
      isRecord(d) && d.migrations_dir !== undefined
        ? { ...d, migrations_dir: move(d.migrations_dir) }
        : d,
    )
  // A container image is a registry reference or a Dockerfile path: only files move.
  if (Array.isArray(out.containers))
    out.containers = out.containers.map((c) =>
      isRecord(c) && typeof c.image === 'string' && existsSync(resolve(from, c.image))
        ? { ...c, image: move(c.image) }
        : c,
    )
  return out
}

/** The app's config for one environment. */
export interface AppConfig {
  /** The file it came from. */
  file: string
  /** As written. */
  raw: WranglerConfig
  /** Flattened for `env` (or the top level). */
  config: WranglerConfig
  env: string | undefined
  notes: string[]
}

/** Reads and flattens the app's Wrangler config, or `undefined` when the app has none. */
export function readAppConfig(
  root: string,
  options: { config?: string | undefined; env?: string | undefined } = {},
): AppConfig | undefined {
  const file = findConfigFile(root, options.config)
  if (!file) {
    if (options.env)
      throw new WranglerConfigError(
        `fyrqo/adapters/cloudflare: environment "${options.env}" asked for, but there is no ${CLOUDFLARE_CONFIG_FILES.join(' / ')}`,
      )
    return undefined
  }
  const raw = parseConfig(readFileSync(file, 'utf8'), file)
  const { config, notes } = flattenEnv(raw, options.env, basename(file))
  return { file, raw, config, env: options.env, notes }
}

/** The service of `services` an adapter works for, and whether the adapter is its own or the project's. */
export interface OfService {
  name: string
  ownAdapter: boolean
}

/**
 * What Cloudflare knows the app by: the `name` in its Wrangler config, else its package's. A service's name comes after
 * it (`shop-web`), so that no service replaces another. One whose own adapter picks a config or an environment
 * (`picked`) is called as that says.
 */
export function workerName(
  root: string,
  config: WranglerConfig = {},
  service?: OfService,
  picked = false,
): string {
  const own = typeof config.name === 'string' ? config.name : undefined
  const app = own ?? appName(root)
  if (!service || (own && picked && service.ownAdapter)) return app
  return serviceName(app, service.name)
}

/** What only one Worker can have, as a message names it: the routes and domains of its config, the queues it consumes. */
export function exclusive(config: WranglerConfig): string[] {
  const routes = [config.route, ...(Array.isArray(config.routes) ? config.routes : [])]
  const queues = isRecord(config.queues) ? config.queues : {}
  return [
    ...routes.map((r) => ['the route', isRecord(r) ? r.pattern : r]),
    ...records(queues.consumers).map((c) => ['the queue', c.queue]),
  ].flatMap(([what, name]) => (typeof name === 'string' ? [`${what} ${name}`] : []))
}

/** `.wrangler/deploy/config.json`: points Wrangler (run next to the app's config) at the generated one. */
export function deployRedirect(configDir: string, generated: string): string {
  const from = join(configDir, '.wrangler', 'deploy')
  return `${JSON.stringify({ configPath: relative(from, generated) }, null, 2)}\n`
}

/** Whether the folder of a service's config is its own: a plain `wrangler deploy` there can only mean this service. */
export const ownsFolder = (root: string, app: AppConfig, service?: OfService): boolean =>
  service?.ownAdapter === true &&
  dirname(app.file) !== root &&
  CLOUDFLARE_CONFIG_FILES.includes(basename(app.file))

/** Directory the redirect file goes in: next to the app's config, else the project root. */
export const redirectDir = (root: string, app: AppConfig | undefined): string =>
  app ? dirname(app.file) : root

/** Whether a rule that ends in `*` takes every address of another one. */
export const covers = (rule: string, other: string): boolean =>
  rule.endsWith('*') && other.startsWith(rule.slice(0, -1))

/** Rules as Cloudflare takes them: a long one is cut to its length with a `*`, and one another rule covers goes. */
export function validRules(rules: readonly string[]): string[] {
  const max = CLOUDFLARE_ROUTE_RULE_LENGTH
  const fit = [...new Set(rules.map((r) => (r.length > max ? `${r.slice(0, max - 1)}*` : r)))]
  return fit.filter((rule) => !fit.some((other) => other !== rule && covers(other, rule)))
}

/** Route patterns as `run_worker_first` globs: `/blog/[slug]` → `/blog/*`, `/docs/[...rest]` → `/docs/*` and `/docs`. */
export function workerFirstPatterns(patterns: readonly string[], channels: boolean): string[] {
  const out = new Set<string>()
  for (const pattern of patterns) {
    const segments = pattern.split('/').filter(Boolean)
    const i = segments.findIndex((s) => s.includes('['))
    if (i < 0) {
      out.add(`/${segments.join('/')}`)
      continue
    }
    const base = segments.length && i > 0 ? `/${segments.slice(0, i).join('/')}` : ''
    out.add(`${base}/*`)
    // `[...rest]` and `[[optional]]` also match the prefix itself.
    if (/^\[(\[|\.\.\.)/.test(segments[i] ?? '')) out.add(base || '/')
  }
  if (channels) out.add(`${CHANNEL_PREFIX}*`)
  return validRules([...out])
}
