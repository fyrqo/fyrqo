/**
 * Built-in plugins (RFC 0031 §1) from `fyrqo/plugins`. Both runtimes read the options in the same
 * places as before. Old keys keep working until 1.0 and warn once. With both, the plugin wins.
 * The server entry, host adapter and Rust build each include only the parts in use.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { assertValid } from '#config'
import {
  API_DOCS_ENABLED,
  API_DOCS_PATH,
  CSP_NONCE_SOURCE,
  ETAG,
  OPENAPI_ENABLED,
  OPENAPI_PATH,
  OPENAPI_SERVE,
} from '#config/defaults'
import { isRecord } from '#config/guards'
import type { Plugin } from '#server'
import { BUILTIN_PLUGINS, type BuiltinPluginName, isBuiltinName } from '#server'
import type { CachePluginOptions } from '#server/builtin-plugins'
import type { ApiConfig, FyrqoConfig, ResolvedApi, ResolvedConfig } from './config.ts'
import type { BuiltinFeatures } from './crate-version.ts'
import { servedChannels } from './modules.ts'
import { CONFIG_FILE } from './out-dir.ts'
import { cors as corsSpec } from './schema-app.ts'
import { warnOnce } from './warn-once.ts'

/** Any built-in plugin, as its factory makes it: the name says the options' type. */
type AnyBuiltin = ReturnType<typeof import('./builtin-plugins.ts')[BuiltinPluginName]>

/** The members a built-in plugin has: anything else (a hook) is not Fyrqo's. */
const BUILTIN_MEMBERS = new Set(['name', 'options'])

/**
 * A built-in plugin, made by its factory: a name of `fyrqo/plugins` and options, nothing else. A plugin with such a
 * name and hooks of its own is refused, so no code of a plugin runs at a built-in's place in the request.
 */
function isBuiltinPlugin(p: Plugin): p is AnyBuiltin {
  if (!isBuiltinName(p.name)) return false
  const extra = Object.keys(p).filter((k) => !BUILTIN_MEMBERS.has(k))
  if (extra.length > 0 || !isRecord(Reflect.get(p, 'options')))
    throw new Error(
      `[fyrqo] ${CONFIG_FILE}: \`${p.name}\` is a built-in plugin: make it with ${p.name}() from fyrqo/plugins (a plugin can't take its name${extra.length > 0 ? `, nor add ${extra.join(', ')}` : ''})`,
    )
  return true
}

/** A config key a built-in plugin replaces. */
interface OldKey {
  /** Where it is in `fyrqo.config.ts`. */
  key: string
  plugin: BuiltinPluginName
  read(config: FyrqoConfig): unknown
  /** The plugin call that does what `value` did, or `undefined` when `value` turns it off (the default now). */
  call(value: unknown): string | undefined
}

/** `value` as JSON in a line of code (a RegExp as its source, as the config's JSON has it). */
const literal = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) => (v instanceof RegExp ? v.source : v)) ?? ''

// A migration message must never serialize credentials or user data from the old options.
function serverKey(
  key: 'health' | 'metrics' | 'profile' | 'telemetry' | 'logs' | 'requestId',
): OldKey {
  return {
    key: `server.${key}`,
    plugin: key,
    read: (c) => c.server?.[key],
    call: (v) =>
      v === false
        ? undefined
        : v === true
          ? `${key}()`
          : key === 'telemetry'
            ? 'telemetry(telemetryOptions)'
            : `${key}(${literal(v)})`,
  }
}

export const OLD_KEYS: readonly OldKey[] = [
  {
    key: 'app.session',
    plugin: 'sessions',
    read: (c) => c.app?.session,
    call: () => 'sessions(sessionsOptions)',
  },
  {
    key: 'api.openapi',
    plugin: 'openapi',
    read: (c) => c.api?.openapi,
    call: (v) =>
      isRecord(v) && v.enabled !== undefined
        ? 'openapi(openapiOptions)'
        : 'openapi({ ...openapiOptions, enabled: false })',
  },
  {
    key: 'api.docs',
    plugin: 'apiDocs',
    read: (c) => c.api?.docs,
    call: (v) =>
      isRecord(v) && v.enabled !== undefined
        ? 'apiDocs(apiDocsOptions)'
        : 'apiDocs({ ...apiDocsOptions, enabled: false })',
  },
  serverKey('health'),
  serverKey('metrics'),
  serverKey('profile'),
  serverKey('telemetry'),
  serverKey('logs'),
  serverKey('requestId'),
  {
    key: 'backend.cors',
    plugin: 'cors',
    read: (c) => c.backend?.cors,
    call: (v) => (v ? `cors(${literal(v)})` : undefined),
  },
  {
    key: 'app.rateLimit',
    plugin: 'rateLimit',
    read: (c) => c.app?.rateLimit,
    call: (v) => `rateLimit(${literal(v)})`,
  },
  {
    key: 'app.cache',
    plugin: 'cache',
    read: (c) => c.app?.cache,
    call: (v) => `cache(${literal(v)})`,
  },
  {
    key: 'app.cdn',
    plugin: 'cache',
    read: (c) => c.app?.cdn,
    call: (v) => `cache({ cdn: ${literal(v)} })`,
  },
  {
    key: 'server.compression',
    plugin: 'compression',
    read: (c) => c.server?.compression,
    call: (v) =>
      v === true
        ? 'compression()'
        : isRecord(v) && v.enabled !== false
          ? `compression(${literal(v)})`
          : undefined,
  },
  {
    key: 'app.etag',
    plugin: 'etag',
    read: (c) => c.app?.etag,
    call: (v) => (v === true ? 'etag()' : undefined),
  },
  {
    key: 'security',
    plugin: 'securityHeaders',
    read: (c) => c.security,
    call: (v) => `securityHeaders(${literal(v)})`,
  },
]

/** An old key the config sets: what `fyrqo doctor` lists and the start warns about. */
export interface OldKeyUse {
  key: string
  plugin: BuiltinPluginName
  /** The plugin call to write instead; `undefined` when the key only turns the feature off (the default). */
  line: string | undefined
  /** The plugin is listed too: its options win. */
  both: boolean
}

/** The old keys `written` sets. */
export function oldKeys(written: FyrqoConfig, listed: ReadonlySet<string>): OldKeyUse[] {
  return OLD_KEYS.filter((k) => k.read(written) !== undefined).map((k) => ({
    key: k.key,
    plugin: k.plugin,
    line: k.call(k.read(written)),
    both: listed.has(k.plugin),
  }))
}

/** What to do about an old key, in a sentence. */
export function oldKeyFix(use: OldKeyUse): string {
  if (use.both)
    return `remove \`${use.key}\`: the ${use.plugin}() plugin is listed, and its options are used`
  if (!use.line)
    return `remove \`${use.key}\`: it is off unless the ${use.plugin}() plugin is listed`
  const binding = `${use.plugin}Options`
  const move = use.line.includes(binding)
    ? `move \`${use.key}\` to \`const ${binding}\`, then `
    : ''
  return `${move}write \`plugins: [${use.line}]\` (import { ${use.plugin} } from 'fyrqo/plugins') and remove \`${use.key}\``
}

/** Warns once about each old key in use. */
function warnOldKeys(uses: readonly OldKeyUse[], root: string): void {
  for (const use of uses)
    warnOnce(
      root,
      `\`${use.key}\` is the ${use.plugin}() plugin now (RFC 0031), and works until 1.0: ${oldKeyFix(use)}.`,
    )
}

/** The config with the built-in plugins' options where their old keys are, and the other plugins. */
export interface WithBuiltins {
  config: FyrqoConfig
  /** The plugins that are not built-ins: the ones whose hooks run. */
  plugins: Plugin[]
  /** The old keys the config sets. */
  oldKeys: OldKeyUse[]
  idempotency?: { ttl?: number }
}

/** The cache options of `app.cache`, from `cache()`'s (without `cdn`, which is `app.cdn`). */
function cacheOptions(
  o: CachePluginOptions,
): NonNullable<NonNullable<FyrqoConfig['app']>['cache']> {
  const { cdn: _cdn, ...rest } = o
  return rest
}

/** The names of all plugins that a config lists, by its list of those that are no built-ins. */
const namesOf = new WeakMap<readonly Plugin[], string[]>()

/** The names of the plugins of a resolved config as it lists them, the built-ins among them. */
export const pluginNames = (plugins: readonly Plugin[]): string[] =>
  namesOf.get(plugins) ?? plugins.map((p) => p.name)

/** The options that the built-ins among `listed` stand for, each at its key: `health()` is `server.health`. */
export function builtinOptions(listed: readonly Plugin[]): FyrqoConfig {
  const config: FyrqoConfig = {}
  for (const p of listed) if (isBuiltinPlugin(p)) apply(config, p)
  return config
}

/**
 * Splits the built-in plugins from the others, and puts their options where the old keys put them (RFC 0031 §1).
 * A built-in listed twice is an error; an old key warns once per start, and the plugin wins over it.
 */
export function withBuiltins(
  written: FyrqoConfig,
  listed: readonly Plugin[],
  root = '',
): WithBuiltins {
  const plugins: Plugin[] = []
  namesOf.set(
    plugins,
    listed.map((p) => p.name),
  )
  const builtins: AnyBuiltin[] = []
  for (const p of listed) {
    if (!isBuiltinPlugin(p)) {
      plugins.push(p)
      continue
    }
    if (builtins.some((b) => b.name === p.name))
      throw new Error(
        `[fyrqo] ${CONFIG_FILE}: the ${p.name}() plugin is listed twice in \`plugins\``,
      )
    if (p.name === 'cors') assertValid(p.options, corsSpec, 'cors() plugin')
    builtins.push(p)
  }
  const idempotency = builtins.find((b) => b.name === 'idempotency')?.options
  if (
    idempotency &&
    (Object.keys(idempotency).some((k) => k !== 'ttl') ||
      (idempotency.ttl !== undefined &&
        (!Number.isSafeInteger(idempotency.ttl) || idempotency.ttl <= 0)))
  )
    throw new Error(
      '[fyrqo] idempotency() accepts only an optional positive integer ttl in seconds.',
    )
  const uses = oldKeys(written, new Set(builtins.map((b) => b.name)))
  warnOldKeys(uses, root)
  if (builtins.length === 0) return { config: written, plugins, oldKeys: uses }
  const config: FyrqoConfig = {
    ...written,
    backend: { ...written.backend },
    app: { ...written.app },
    server: { ...written.server },
  }
  for (const b of builtins) apply(config, b)
  return { config, plugins, oldKeys: uses, ...(idempotency ? { idempotency } : {}) }
}

/** One built-in's options, where its old key puts them. */
function apply(config: FyrqoConfig, b: AnyBuiltin): void {
  const app = config.app ?? {}
  config.app = app
  switch (b.name) {
    case 'cors':
      config.backend = { ...config.backend, cors: b.options }
      return
    case 'rateLimit':
      app.rateLimit = b.options
      return
    case 'cache': {
      app.cache = cacheOptions(b.options)
      if (b.options.cdn) app.cdn = b.options.cdn
      else delete app.cdn
      return
    }
    case 'compression':
      config.server = { ...config.server, compression: b.options }
      return
    case 'etag':
      app.etag = true
      return
    case 'sessions':
      app.session = b.options
      return
    case 'openapi':
      config.api = { ...config.api, openapi: { enabled: true, ...b.options } }
      return
    case 'apiDocs':
      config.api = { ...config.api, docs: { enabled: true, ...b.options } }
      return
    case 'health':
    case 'metrics':
    case 'logs':
    case 'profile':
    case 'requestId':
    case 'telemetry':
      config.server = { ...config.server, [b.name]: b.options }
      return
    case 'securityHeaders':
      config.security = b.options
  }
}

/** `referencePages` of each app, by its resolved `api`: that type is public, and this is for the build alone. */
const pagesOf = new WeakMap<ResolvedApi, string[]>()

/**
 * Where `openapi()` and `apiDocs()` serve, in any stage: the document, the reference page and, below it, those of its
 * `clients` and of the other services. They are not routes: no guard and no `before` hook runs for them.
 */
export const referencePages = (api: ResolvedApi): string[] => pagesOf.get(api) ?? []

/** Notes them, from the options and the names of the services. */
export function noteReferencePages(
  api: ResolvedApi,
  { openapi, docs }: ApiConfig,
  services: string[],
): void {
  // An option with a value per stage counts as on: the same hooks run in every stage.
  const document = (openapi?.enabled ?? OPENAPI_ENABLED) && (openapi?.serve ?? OPENAPI_SERVE)
  const page = (docs?.path ?? API_DOCS_PATH).replace(/\/+$/, '')
  const others = [...(docs?.clients ?? []), ...services].map((name) => `${page}/${name}`)
  pagesOf.set(api, [
    ...(document ? [openapi?.path ?? OPENAPI_PATH] : []),
    ...((docs?.enabled ?? API_DOCS_ENABLED) ? [page || '/', ...others] : []),
  ])
}

/** Which built-ins the server needs the code of (and the Rust binary the feature of). */
export type BuiltinUse = Partial<Record<BuiltinPluginName, boolean>>

/** The app's source files (in `srcDir`), each with its text. */
export function* appSources(srcDir: string): Generator<[file: string, text: string]> {
  if (!existsSync(srcDir)) return
  for (const f of new Bun.Glob('**/*.{ts,tsx,js,jsx,mts,mjs}').scanSync({ cwd: srcDir })) {
    const file = join(srcDir, f)
    yield [file, readFileSync(file, 'utf8')]
  }
}

/** Which `needles` the app's source files have: a route's rules may name a built-in's key. */
function sourcesMention(srcDir: string, needles: readonly string[]): Set<string> {
  const found = new Set<string>()
  for (const [, text] of appSources(srcDir)) {
    for (const n of needles) if (text.includes(n)) found.add(n)
    if (found.size === needles.length) break
  }
  return found
}

/** Whether a path rule of the config sets `key`. */
export const ruled = (config: ResolvedConfig, key: string): boolean =>
  Object.values(config.rules).some((r) => isRecord(r) && r[key] !== undefined && r[key] !== null)

/**
 * The built-ins this app uses: listed or set by an old key (both are in the resolved config by now), or, for `cors`
 * and `rateLimit`, a key of the config's path rules or a source file that names it (a route's `rules`). A source
 * that names a key it doesn't set only costs the bytes; one the build doesn't see refuses the request rather than
 * skip a limit.
 */
export function builtinUse(config: ResolvedConfig): BuiltinUse {
  const mentioned = sourcesMention(config.srcDir, ['cors', 'rateLimit', 'idempotent'])
  const compression = config.server.compression
  // A channel answers the pages of the trusted origins over SSE as it does over WebSocket.
  const sharedChannels = !!config.app.trustedOrigins?.length && servedChannels(config).length > 0
  return {
    sessions: Boolean(config.app.session),
    idempotency: config.idempotency !== undefined || mentioned.has('idempotent'),
    openapi: config.api.openapiPath !== null,
    apiDocs: config.api.docs !== null,
    health: !!config.server.health,
    metrics: !!config.server.metrics,
    profile: !!config.server.profile,
    telemetry: !!config.server.telemetry,
    logs: !!config.server.logs,
    requestId: !!config.server.requestId,
    cors:
      Boolean(config.app.cors) || ruled(config, 'cors') || mentioned.has('cors') || sharedChannels,
    rateLimit:
      config.app.rateLimit !== undefined ||
      ruled(config, 'rateLimit') ||
      mentioned.has('rateLimit'),
    cache: config.app.cdn !== undefined,
    compression: compression === true || (isRecord(compression) && compression.enabled !== false),
    etag: (config.app.etag ?? ETAG) === true,
    securityHeaders:
      Object.keys(config.security).length > 0 ||
      JSON.stringify(config.headers).includes(CSP_NONCE_SOURCE),
  }
}

/** The handler's part of each built-in (`@fyrqo/server`'s export), by name; `compression` is the server's. */
const HANDLER_CODE: Partial<Record<BuiltinPluginName, string>> = {
  sessions: 'sessionsCode',
  idempotency: 'idempotencyCode',
  cors: 'corsCode',
  rateLimit: 'rateLimitCode',
  cache: 'cdnCode',
  etag: 'etagCode',
  securityHeaders: 'securityCode',
}

/** What the server entry imports and passes to `createAppHandler` for the built-ins in use. */
export function builtinsEntry(use: BuiltinUse, ttl?: number): { imports: string[]; arg: string } {
  const parts = BUILTIN_PLUGINS.flatMap((name) => {
    const code = HANDLER_CODE[name]
    return use[name] && code ? [[name, code] as const] : []
  })
  if (parts.length === 0) return { imports: [], arg: '' }
  const entries = parts.map(([n, c]) => `${n}: ${c}`)
  if (ttl !== undefined && use.idempotency) entries.push(`idempotencyTtl: ${JSON.stringify(ttl)}`)
  return {
    imports: [`import { ${parts.map(([, c]) => c).join(', ')} } from '@fyrqo/server'`],
    arg: `, builtins: { ${entries.join(', ')} }`,
  }
}

const USE_SHELF = "import { useShelf } from '@fyrqo/server'"
const JOIN_WORKERS = "import { joinWorkers } from '@fyrqo/server'"

/**
 * What the server entry of `config`'s app imports, passes to `createAppHandler` and exports as `compressor` (the
 * `compression()` plugin's code, for the production server's `serveOptions.compress`; never a Worker's). A server of
 * its own gets what joins its workers too.
 */
export function serverEntryBuiltins(
  config: ResolvedConfig,
): ReturnType<typeof builtinsEntry> & { compressor: string } {
  const use = builtinUse(config)
  // Vercel's and Cloudflare's hosts start no workers of their own.
  const own = config.adapter?.serverTarget !== 'browser'
  // A program in front of it gives out fresh copies of its answers.
  const front = own && config.backend.runtime === 'duoryn'
  const { imports, arg } = builtinsEntry(use, config.idempotency?.ttl)
  return {
    imports: own ? [...imports, JOIN_WORKERS, ...(front ? [USE_SHELF] : [])] : imports,
    arg: own ? `, workers: joinWorkers${front ? ', shelf: useShelf' : ''}${arg}` : arg,
    compressor: `/** The compression() plugin's code, for the production server. */\n${own && use.compression ? "export { compressor } from '@fyrqo/serve/compress'" : 'export const compressor = undefined'}`,
  }
}

/** The `fyrqo` crate's Cargo feature of each built-in; `compression` is `fyrqo-server`'s. */
const CRATE_FEATURES: Record<BuiltinPluginName, string> = {
  cors: 'cors',
  rateLimit: 'rate-limit',
  cache: 'cache',
  compression: 'compression',
  etag: 'etag',
  securityHeaders: 'security-headers',
  sessions: 'sessions',
  idempotency: 'idempotency',
  openapi: 'openapi',
  apiDocs: 'api-docs',
  health: 'health',
  metrics: 'metrics',
  profile: 'profile',
  telemetry: 'telemetry',
  logs: 'logs',
  requestId: 'request-id',
}

const HOST = new Set<BuiltinPluginName>([
  'compression',
  'health',
  'metrics',
  'profile',
  'telemetry',
  'logs',
  'requestId',
])

/** The `fyrqo` crate's features for the built-ins in use (each compiled out without its feature). */
export function crateFeatures(use: BuiltinUse): string[] {
  return BUILTIN_PLUGINS.filter((n) => !HOST.has(n) && use[n]).map((n) => CRATE_FEATURES[n])
}

/** `fyrqo-server`'s features for the built-ins in use. */
export function serverCrateFeatures(use: BuiltinUse): string[] {
  return BUILTIN_PLUGINS.filter((n) => HOST.has(n) && use[n]).map((n) => CRATE_FEATURES[n])
}

/** Both crates' features for the built-ins in use: what the generated Cargo.toml turns on. */
export function builtinFeatures(use: BuiltinUse): BuiltinFeatures {
  return { fyrqo: crateFeatures(use), server: serverCrateFeatures(use) }
}
