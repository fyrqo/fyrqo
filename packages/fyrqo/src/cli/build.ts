import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { BuildConfig, BuildMetafile, BunPlugin } from 'bun'
import type { DevTransforms } from '#compiler'
import { BROWSER_DEFINE, builtInEnv, fyrqoPlugin, inputFile, RouteCuts } from '#compiler'
import {
  API_SECURITY_CHECK,
  CACHE_IMMUTABLE,
  CHANNEL_PREFIX,
  ISLAND_PRELOAD,
  ISLAND_SHARED_PRELOAD_BYTES,
  SOURCEMAP_DIR,
} from '#config/defaults'
import { ASSETS_PREFIX, I18N_CHUNK_PREFIX } from '#config/defaults-assets'
import { SERVICE_DOCUMENT_FILE } from '#config/defaults-services'
import { writeIfChanged } from '#config/fs'
import { isRecord } from '#config/guards'
import { type HeaderRule, hashesStyles, resolveSecurity } from '#config/headers'
import { mediaType } from '#config/http'
import { PREFERENCES_KEY, REFLECT_KEY } from '#config/keys'
import { missingPackages } from '#config/packages'
import { describeLists, served, unmatched } from '#config/paths'
import { besideSource } from '#i18n/resolve'
import {
  apiDts,
  contractMismatches,
  openapiDocument,
  operationSchemas,
  schemaGaps,
  undeclaredSchemes,
  useJsonSchemaConverter,
} from '#openapi'
import { checkedByLibrary, portableError } from '#openapi/portable'
import { type ChannelModule, type ContractSchemas, contractSchemas, unhandled } from '#realtime'
import type { RouteDef } from '#router'
import { folderRegex } from '#router/match'
import { buildRules, layoutSource, verifyHookLists } from '#router/rules'
import {
  type BoundaryFile,
  endpointPrefixes,
  importPath,
  type ScanResult,
  scanRoutes,
} from '#router/scan'
import type { AppOptions, Builtin, ClientManifest } from '#server'
import { checkImplementations } from './api-command.ts'
import { apiDocsPages } from './api-docs-pages.ts'
import { hooksModule, writeAppTypes, writeRouteTypes } from './app-types.ts'
import { builtinGuard, serverOnlyMessage, serverOnlyReaches, testKitGuard } from './boundary.ts'
import { serverEntryBuiltins } from './builtins.ts'
import { cacheId } from './cache-id.ts'
import { hideMaps, integrityOf, islandLoader, reuseFiles } from './client-build.ts'
import { syncClients } from './clients.ts'
import { compressedSizes } from './compressed-size.ts'
import { type ResolvedConfig, underAssets } from './config.ts'
import {
  type CrateInfo,
  findCrates,
  type RustLoader,
  rustClientGuard,
  rustImportPlugin,
  rustTarget,
  WASM_FILE,
  workerClientGuard,
} from './crates.ts'
import { buildStyles, type Styles, type StylesInput } from './css-build.ts'
import {
  cssOrder,
  cssReach,
  cssSources,
  type ImportGraph,
  importGraph,
  planCss,
} from './css-split.ts'
import { affectedPages, type DevModules } from './dev-modules.ts'
import type { DevPackages } from './dev-packages.ts'
import { browserElements } from './element-imports.ts'
import { writeElementTypes } from './element-types.ts'
import { elementEntries } from './elements.ts'
import {
  assertPublicEnv,
  type BuildEnv,
  findSecrets,
  publicEnv,
  requiredServerEnv,
  secrets,
  secretsMessage,
  serverEnvMessage,
  writeEnvTypes,
} from './env.ts'
import { beforePaintScripts, type ReflectedStore, reflectModule } from './head-scripts.ts'
import { resolveHeaderRules, ruleCacheRules } from './headers.ts'
import { serverHost } from './host-modules.ts'
import {
  appI18nOptions,
  compileCatalogs,
  type Entry,
  type Extraction,
  extractProject,
  headIds,
  localeTypes,
  localeWarnings,
  localizeOptions,
  preferenceScript,
  runtimeConfig,
  staticLocaleScript,
  syncCatalogs,
  writeIslandChunks,
} from './i18n/index.ts'
import { writeLocaleManifest } from './i18n/manifest.ts'
import { pathCheckWarning } from './i18n/path-checks.ts'
import { translatedPatterns } from './i18n/paths.ts'
import { type ManifestIcon, webIcons } from './icons.ts'
import { ImagePipeline } from './images/index.ts'
import {
  clientImports,
  elementsId,
  scriptInventory,
  sharedImports,
  writeInventory,
  writeSizes,
} from './inventory.ts'
import { entryJobs, queueNames } from './job-apps.ts'
import { jobFiles, writeJobsManifest } from './jobs-build.ts'
import { cssCoverage, type LoadingReport } from './loading-report.ts'
import { moduleFiles, servedChannels } from './modules.ts'
import { dataForTypes, dataIn, driverSource } from './native-data.ts'
import { checkOutDir } from './out-dir.ts'
import { resolveFrom } from './packages.ts'
import {
  hasLifecycle,
  verifyServerPlugins,
  writePluginFiles,
  writePluginsModule,
  writePluginTypes,
} from './plugins.ts'
import { writeSeed } from './prerender.ts'
import { copyPublic } from './public-assets.ts'
import { mergeHead, writePwa } from './pwa.ts'
import {
  appModules,
  type HooksFound,
  type HookUse,
  reactiveModules,
  reportHooks,
} from './reactive-modules.ts'
import { areaSpecifier } from './resolve.ts'
import { checkComponents } from './route-components.ts'
import { buildAddon, buildWasm, writeRustTypes } from './rust.ts'
import { ADDON_FILE } from './rust-addon.ts'
import { rustApiFiles } from './rust-api.ts'
import { loadServer } from './server-error.ts'
import { bundleServerPackages, type ServerPackages } from './server-packages.ts'
import { isolationMessage, serviceOwners } from './service-run.ts'
import { assertSources } from './sources.ts'
import { UrlFiles, type UrlScript } from './url-files.ts'
import { validatorCode } from './validator-code.ts'
import { warnOnce } from './warn-once.ts'
import { ownDrivers, perProcessState, workersKvNote } from './worker-state.ts'
import { serverlessChannelsNote, serverlessJobsNotes, serverlessNote } from './workers.ts'

/**
 * `rust:` imports in the TS server bundle: the dev addon, a release addon next to the
 * bundle (Bun, Node, Deno), or Wasm on edge targets. The Rust runtime links crates directly.
 */
async function prepareRust(
  config: ResolvedConfig,
  serverDir: string,
  options: BuildOptions,
  crates: CrateInfo[],
): Promise<{ crates: CrateInfo[]; loader: RustLoader }> {
  if (!crates.some((c) => c.exports.length > 0))
    return { crates, loader: { kind: 'stub', reason: 'No #[fyrqo::export] functions found.' } }
  // What any build has: the types are the same whatever this one is for.
  writeRustTypes(config.workDir, findCrates(config.root, config.backend.crate))
  // loadApp runs the TS handler directly, even for a project deployed as a Rust binary.
  // It has no dev watcher to compile the bindings before the first request.
  if (options.inProcess) {
    const file = await buildAddon(config, crates, join(serverDir, ADDON_FILE), { release: false })
    return { crates, loader: { kind: 'addon', file } }
  }
  if (options.dev)
    return {
      crates,
      loader: options.addon
        ? { kind: 'addon', file: options.addon }
        : { kind: 'stub', reason: 'The Rust addon failed to build; see the dev server output.' },
    }
  // The Rust runtime links the crates; the TS bundle (used for checks) loads an addon only if
  // one is supplied through FYRQO_ADDON.
  // On an edge target the deployed server is the Rust Worker; the TS bundle there can't load
  // a Node addon at all.
  if (config.backend.runtime === 'rust')
    return {
      crates,
      loader:
        config.adapter?.serverTarget === 'browser'
          ? {
              kind: 'stub',
              reason: 'The Rust runtime links the crates; this TS bundle is not deployed.',
            }
          : { kind: 'addon' },
    }
  if (config.adapter?.serverTarget === 'browser') {
    const out = join(serverDir, WASM_FILE)
    const glue = await buildWasm(config, crates, out, (m) => console.log(`  ${m}`))
    return { crates, loader: { kind: 'wasm', file: `./${WASM_FILE}`, ...(glue ? { glue } : {}) } }
  }
  await buildAddon(config, crates, join(serverDir, ADDON_FILE), {
    release: config.rust.release,
    log: (m) => console.log(`  ${m}`),
  })
  return { crates, loader: { kind: 'addon' } }
}

const here = import.meta.dir

/**
 * Resolves `fyrqo/*` and `@fyrqo/*` imports (including compiler-emitted ones) from this package, and the packages
 * of a feature that fyrqo's own modules import (`@tauri-apps/api` in `fyrqo/tauri/client`) from the app at `root`,
 * which installs them (RFC 0013); when it has not, the build fails with the command that does.
 */
export function frameworkResolver(
  root: string,
  router?: { entry: string; file: string },
): BunPlugin {
  return {
    name: 'fyrqo:resolve',
    setup(build) {
      if (router)
        build.onResolve({ filter: /fyrqo-router\.fyrqo$/ }, ({ path, importer }) =>
          !importer && path === router.entry ? { path: router.file } : undefined,
        )
      build.onResolve({ filter: /^(@fyrqo\/[\w-]+|fyrqo)(\/.*)?$/ }, (args) => ({
        path: Bun.resolveSync(areaSpecifier(args.path), here),
      }))
      build.onResolve({ filter: /^@tauri-apps\/api(\/.*)?$/ }, (args) => {
        const path = resolveFrom(root, args.path)
        if (!path) throw new Error(missingPackages('tauri', ['@tauri-apps/api']))
        return { path }
      })
    },
  }
}

interface BrowserBuild {
  key: string
  files: string[]
  graph: ImportGraph
  islands: Record<string, string>
  router: string | undefined
}

export interface BuildOptions {
  loading?: LoadingReport
  progress?: (phase: string) => void
  /** The live server imports app.js directly and includes this script in its head and CSP. */
  devClient?: string
  packages?: DevPackages
  modules?: DevModules
  edits?: string[]
  transforms?: DevTransforms
  /** What the last dev build warned about: the next one says only what is new. */
  told?: Set<string>
  /** Only after a code edit with unchanged CSS inputs and compilation options. */
  previous?: { styles: NonNullable<BuildResult['devStyles']>; dir: string }
  /** Only provided by the watcher for edits confined to known server modules. */
  reuse?: { browser: BrowserBuild; dir: string; inputs: string[] }

  dev?: boolean
  /** Output directory (dist, or a per-rebuild dev directory). */
  outDir?: string
  /** The output directory was made for this build (`stageOutput`): there is nothing of an earlier one to remove. */
  staged?: boolean
  /** The test kit runs this handler locally, independent of its deployment adapter. */
  inProcess?: boolean
  /** Dev: the Node-API addon already built for `rust:` imports (absolute path). */
  addon?: string
  /** Dev: the image pipeline, kept across rebuilds (it serves `/_fyrqo/img/`, or `img/` in `assetsPrefix`, on demand). */
  images?: ImagePipeline
  /** The environment the build reads variables from. Default: `process.env`. */
  env?: BuildEnv
}

export interface BuildResult {
  routeSizes?: ReturnType<typeof writeSizes>
  browser?: BrowserBuild
  clientDir: string
  serverEntry: string
  /** Rebundle a dev stylesheet independently when its import graph is unchanged. */
  devStyles?: {
    patterns?: string[] | undefined
    registries: boolean
    options: AppOptions
    entries: string[]
    sheet: Styles
    manifest: ClientManifest
    refresh: () => Promise<Styles>
  }
  /** Client JS files with brotli sizes, for the report and budgets. */
  sizes: { file: string; bytes: number; brotli: number }[]
  cssBytes: number
  /** Documents served at fixed paths (OpenAPI, API docs): part of the app options. */
  builtins: Builtin[]
  /** Response header rules (`security`, `headers` and the headers of `rules`), as every host applies them. */
  headers: Required<HeaderRule>[]
  /** The same, with the `cache` of `rules` for the files a host serves itself (`_headers`, the file server). */
  fileHeaders: Required<HeaderRule>[]
  /** The page `head`: the config's, plus the icon and PWA tags. */
  head: string
  /** Module inputs (absolute paths). Live styles track their own inputs on each refresh. */
  inputs: string[]
  /** The files the browser build bundled or inlined (absolute paths): what the SBOM marks as client code. */
  clientInputs: string[]
  /** The files whose code is in the server's bundle, or beside it (absolute paths): the SBOM's server code. */
  serverInputs: string[]
  /** Components that are islands only because of a hook they import. */
  hookIslands: HookUse[]
  /** npm packages that are next to the server, because a bundle cannot hold them. */
  packages?: ServerPackages
}

/** The files that the outputs of a build hold code of (absolute paths), without what was read and then dropped. */
const bundledFiles = (metafile: BuildMetafile | undefined): string[] => {
  const files = Object.values(metafile?.outputs ?? {}).flatMap(({ inputs }) =>
    Object.entries(inputs).flatMap(([file, { bytesInOutput }]) => (bytesInOutput ? [file] : [])),
  )
  return [...new Set(files)]
    .filter((file) => !file.includes(':') || isAbsolute(file))
    .map((file) => resolve(file))
    .sort()
}

/** Stops a build that breaks the line between server and browser code, leaving no browser files behind. */
function refuse(clientDir: string, message: string): never {
  rmSync(clientDir, { recursive: true, force: true })
  throw new BoundaryError(message)
}

/** The full diagnostic belongs in the local terminal only. */
export class BoundaryError extends Error {}

function fail(label: string, logs: readonly { message: string }[]): never {
  // One message per problem: a missing package fails each import of it the same way.
  const messages = [...new Set(logs.map((l) => `  ${l.message}`))]
  throw new Error(`${label} failed:\n${messages.join('\n')}`)
}

/** `export const search = …` (or `export { search }`): the module parses its query string. */
const SEARCH_EXPORT =
  /export\s+(?:const|let|var|function)\s+search\b|export\s*\{[^}]*\bsearch\b[^}]*\}/

/** Whether a route file exports a `search` schema (cheap: the file text, no import). */
export function exportsSearch(file: string): boolean {
  return SEARCH_EXPORT.test(readFileSync(file, 'utf8'))
}

/** Names the modules of a generated entry as they are asked for, each with its line in `imports`. */
function moduleNames(genDir: string, imports: string[]): (file: string) => string {
  const names = new Map<string, string>()
  return (file) => {
    let n = names.get(file)
    if (!n) {
      n = `m${names.size}`
      names.set(file, n)
      imports.push(`import * as ${n} from ${JSON.stringify(importPath(genDir, file))}`)
    }
    return n
  }
}

/** Writes the generated server entry that statically imports every route module. */
async function writeServerEntry(
  config: ResolvedConfig,
  genDir: string,
  dev: boolean,
  endpoints: ReadonlyMap<string, string>,
): Promise<{ file: string; scan: ScanResult; validators: boolean }> {
  // Translated: locale resolution and links, which the handler is given (apps without `i18n` bundle none).
  const i18n = config.i18n ? "import * as i18n from '@fyrqo/i18n/resolve'" : ''
  const scan = await scanRoutes(config.routesDir, {
    endpoints,
    apiBase: config.api.base,
    routes: config.backend.routes,
  })
  reportLists(config, scan)
  checkComponents(scan, config.root, dev)
  const imports: string[] = []
  const name = moduleNames(genDir, imports)
  const boundary = (b: BoundaryFile): string =>
    `{ page: ${name(b.file)}, layouts: [${b.layouts.map(name).join(', ')}] }`
  const boundaries = (b: { error?: BoundaryFile; notFound?: BoundaryFile }, parts: string[]) => {
    if (b.error) parts.push(`error: ${boundary(b.error)}`)
    if (b.notFound) parts.push(`notFound: ${boundary(b.notFound)}`)
    return parts
  }
  const routes = scan.routes.map((r) => {
    const parts = [`id: ${JSON.stringify(r.id)}`, `pattern: ${JSON.stringify(r.pattern)}`]
    if (r.page) parts.push(`page: ${name(r.page)}`)
    if (r.endpoint) parts.push(`endpoint: ${name(r.endpoint)}`)
    parts.push(`layouts: [${r.layouts.map(name).join(', ')}]`)
    // An endpoint alone: the layouts above it are not rendered, but their rules and `docs` cover it.
    if (r.ruleLayouts) parts.push(`ruleLayouts: [${r.ruleLayouts.map(name).join(', ')}]`)
    // Where each layout's rules come from (a rate limit's count is named by its layout), and which folder a layout's
    // `docs` without a group describe.
    const chain = (r.ruleLayouts ?? r.layouts).map((l) => layoutSource(config.routesDir, l))
    if (chain.length > 0) parts.push(`layoutIds: ${JSON.stringify(chain)}`)
    if (r.loading) parts.push(`loading: ${name(r.loading)}`)
    return `  { ${boundaries(r, parts).join(', ')} }`
  })
  // Named here, not in the text below: a `+loading` that no page uses is imported for this list alone.
  const loading = scan.loading.map(
    (l) => `  { pattern: ${JSON.stringify(l.pattern)}, page: ${name(l.file)} }`,
  )
  const fallbacks = scan.fallbacks.map((f) => {
    const parts = [`id: ${JSON.stringify(f.id)}`, `pattern: ${JSON.stringify(f.pattern)}`]
    const chain = f.layouts.map((l) => layoutSource(config.routesDir, l))
    if (chain.length > 0) parts.push(`layoutIds: ${JSON.stringify(chain)}`)
    return `  { ${boundaries(f, parts).join(', ')} }`
  })
  // Middleware: `handle` from src/hooks.ts (or .js), or the module `hooksFile` names.
  const hooks = ['.ts', '.js'].map((ext) => config.hooksFile + ext).find((f) => existsSync(f))
  if (hooks) imports.push(`import * as hooks from ${JSON.stringify(importPath(genDir, hooks))}`)
  // `search` schemas are parsed with @fyrqo/openapi's validator, passed in so the server has no
  // schema dependency (and apps without `search` don't bundle it).
  const search = scan.routes.some((r) =>
    [r.page, r.endpoint].some((f) => f !== undefined && exportsSearch(f)),
  )
  if (search) imports.push("import { parseSearch } from '@fyrqo/openapi'")
  const validators =
    !dev && (search || scan.routes.some((r) => r.endpoint) || routesUse(config.routesDir, 'action'))
  if (validators) imports.push("export { bindValidators } from '@fyrqo/openapi/validate'")
  // Response validation: only a build that checks responses bundles the check.
  const checkResponse = config.api.validateResponses
  if (checkResponse) imports.push("import { checkResponse } from '@fyrqo/openapi'")
  // Realtime: src/channels/<name>.ts.
  const channels = servedChannels(config)
  for (const [i, c] of channels.entries())
    imports.push(`import * as ch${i} from ${JSON.stringify(importPath(genDir, c.file))}`)
  const channelMap = channels.map((c, i) => `${JSON.stringify(c.name)}: ch${i}`).join(', ')
  // Jobs: src/jobs/<name>.ts.
  const jobs = await entryJobs(config, (f) => importPath(genDir, f))
  imports.push(...jobs.imports)
  const { plugins, lifecycle } = pluginImports(config, genDir, hooks, imports, dev)
  // The built-in plugins' code (RFC 0031 §1): only the parts the app uses.
  const builtins = serverEntryBuiltins(config)
  imports.push(...builtins.imports)
  const code = `// Generated by fyrqo. Do not edit.
import { createAppHandler, renderToString } from '@fyrqo/server'
${imports.join('\n')}
${i18n}

export const routes = [
${routes.join(',\n')}
]

export const fallbacks = [
${fallbacks.join(',\n')}
]

${channels.length ? `export const channels = { ${channelMap} }\nexport const checksChannels = ${checkResponse}\n` : ''}${jobs.exports}
/** \`drivers\` in src/hooks.ts: the app's own data drivers (RFC 0023). */
${driverSource(config.rustDrivers, !!hooks)}
/** \`codecs\` in src/hooks.ts: their media types go in the OpenAPI document (RFC 0031 §6). */
export const serverHooks = ${hooks ? 'hooks' : 'undefined'}
export const codecs = ${hooks ? 'hooks.codecs' : 'undefined'}
${builtins.compressor}
export const loading = [
${loading.join(',\n')}
]

/** Renders every \`+loading\` page to HTML, for the client router. */
export function renderLoading() {
  return loading.map((l) => ({
    pattern: l.pattern,
    html: renderToString(() => l.page.default({}), { resolveIsland: () => undefined, islands: [], dev: false }),
  }))
}

export function createApp(manifest, options, seed) {
${plugins ? `  const host = pluginHost(plugins, routes, ${JSON.stringify(config.plugins.map((p) => p.name))})\n` : ''}  return createAppHandler({ routes${plugins ? ': [...routes, ...(host?.routes ?? [])]' : ''}, fallbacks, manifest, options, seed${config.rustDrivers ? (hooks ? ', hooks: {...hooks, drivers}' : ', hooks: {drivers}') : hooks ? ', hooks' : ''}${channels.length ? ', channels' : ''}${search ? ', parseSearch' : ''}${checkResponse ? ', checkResponse' : ''}${i18n ? ', i18n' : ''}${jobs.arg}${plugins ? ', plugins: host' : ''}${lifecycle ? ', lifecycle: serverLifecycle' : ''}${builtins.arg} })
}
`
  const file = join(genDir, 'server-entry.js')
  mkdirSync(genDir, { recursive: true })
  writeFileSync(file, code)
  return { file, scan, validators }
}

/**
 * Plugins (RFC 0031): the config's `plugins` expression, bundled as code (the config itself reaches the server as
 * JSON), and `onStart` / `onStop` (§5), whose code is only in an app that has them (a plugin, or src/hooks.ts's).
 * None listed, nothing imported.
 */
function pluginImports(
  config: ResolvedConfig,
  genDir: string,
  hooks: string | undefined,
  imports: string[],
  dev: boolean,
): { plugins: string | undefined; lifecycle: boolean } {
  const plugins = writePluginsModule(config.root, genDir, {
    entry: config.service?.entry,
    service: config.service?.name,
    selection: config.service?.pluginSelection,
    custom: config.plugins.length > 0,
    dev,
  })
  if (config.plugins.length && !plugins) verifyServerPlugins(config.plugins, undefined)
  if (plugins)
    imports.push(
      'export { plugins as serverPlugins }',
      `import { plugins } from ${JSON.stringify(plugins)}`,
      "import { pluginHost } from '@fyrqo/server'",
    )
  const lifecycle = plugins !== undefined || (hooks !== undefined && hasLifecycle(hooks))
  if (lifecycle) imports.push("import { serverLifecycle } from '@fyrqo/server'")
  return { plugins, lifecycle }
}

/** Whether any route file's text has `needle` (cheap: read, not imported; whatever the files are named). */
function routesUse(dir: string, needle: string): boolean {
  if (!existsSync(dir)) return false
  for (const f of new Bun.Glob('**/*.{ts,tsx,js,jsx,mts}').scanSync({ cwd: dir }))
    if (readFileSync(join(dir, f), 'utf8').includes(needle)) return true
  return false
}

/**
 * From the built routes: the OpenAPI document and docs page (served as builtins by both
 * runtimes), `.fyrqo/types/api.d.ts` for the typed client, and `operations.json` (the JSON
 * Schemas the Rust runtime validates `route()` input with).
 */
async function apiArtifacts(
  config: ResolvedConfig,
  serverDir: string,
  outDir: string,
  entry: string,
  compile: boolean,
): Promise<{ builtins: Builtin[]; validators?: string }> {
  const { api } = config
  const rust = config.backend.runtime === 'rust'
  // A portable app's schemas must validate the same on the Rust runtime: their rules and `pattern` syntax.
  const portable = rust || config.portable
  // `implement(contract, …)` in a route: its contract's method and path are checked against the route's.
  const contracts = routesUse(config.routesDir, 'implement(')
  // `route({ security })` names schemes of `api.security`: checked against them.
  const secured = api.enforced?.security !== undefined || routesUse(config.routesDir, 'security')
  const connects = servedChannels(config).length > 0
  if (!(api.document || api.implements || portable || contracts || secured || connects || compile))
    return { builtins: [] }
  const { routes, channels, codecs } = (await import(entry)) as {
    routes: RouteDef[]
    channels?: Record<string, ChannelModule>
    codecs?: unknown
  }
  const missing = Object.entries(channels ?? {}).flatMap(([name, mod]) =>
    unhandled(mod).map((entry) => `  ${name}: ${entry}`),
  )
  if (missing.length)
    console.warn(
      `[fyrqo] Channels whose contract names what their module has no function for (whoever sends it gets a 404):\n${missing.join('\n')}`,
    )
  const undeclared = undeclaredSchemes(routes, api.enforced?.security ?? {})
  // Enforced (`api.securityCheck: 'enforce'`), no request could pass such a route; documented, it is a gap in it.
  const enforce = (api.enforced?.securityCheck ?? API_SECURITY_CHECK) === 'enforce'
  if (undeclared.length) {
    const message = `Endpoints whose \`security\` names a scheme api.security does not declare${enforce ? ' (a request could never pass)' : ''}:\n${undeclared.map((u) => `  ${u}`).join('\n')}`
    if (enforce) throw new Error(message)
    console.warn(`[fyrqo] ${message}`)
  }
  const wrong = contractMismatches(routes)
  if (wrong.length)
    throw new Error(
      `Endpoints that implement another endpoint's contract:\n${wrong.map((w) => `  ${w}`).join('\n')}`,
    )
  // Asked for a library schema's JSON Schema when the library has no Standard JSON Schema of its own (RFC 0021).
  useJsonSchemaConverter(api.toJsonSchema ?? undefined)
  const operations = operationSchemas(routes, api.validateResponses)
  const validators = compile ? validatorCode(operations, 'js', checkedByLibrary) : ''
  if (portable) {
    const gaps = schemaGaps(routes)
    if (gaps.length)
      throw new Error(
        `Schemas with no JSON Schema form, which the Rust runtime can't validate (give the library's JSON Schema with \`api.toJsonSchema\`, or set \`portable: false\` for a TS-only app):\n${gaps.map((g) => `  ${g}`).join('\n')}`,
      )
    const contracts: Record<string, ContractSchemas> = {}
    for (const [name, mod] of Object.entries(channels ?? {}))
      if (mod.contract) contracts[name] = contractSchemas(mod.contract, api.validateResponses)
    const problem = portableError({
      ...operations,
      ...Object.fromEntries(Object.entries(contracts).map(([n, c]) => [`channel ${n}`, c])),
    })
    if (problem) throw new Error(problem)
    if (rust) {
      writeFileSync(join(serverDir, 'operations.json'), JSON.stringify(operations))
      if (channels) writeFileSync(join(serverDir, 'channels.json'), JSON.stringify(contracts))
    }
  }
  if (api.implements)
    await checkImplementations(
      api.implements.files,
      config.root,
      openapiDocument(routes, api.implements.options, undefined, codecTypes(codecs)),
    )
  if (!api.document) return { builtins: [], validators }
  // Each operation's rate limit and `Cache-Control`, from its route rules (RFC 0019 §7).
  const doc = openapiDocument(
    routes,
    api.document,
    (r, m) => buildRules(r, m, config.app.rules),
    codecTypes(codecs),
  )
  const json = JSON.stringify(doc)
  // A service keeps its document for the other services' reference pages (their service switcher).
  if (config.service) writeIfChanged(join(config.workDir, SERVICE_DOCUMENT_FILE), json)
  const builtins: Builtin[] = []
  if (api.openapiPath)
    builtins.push({ path: api.openapiPath, type: 'application/json', body: json })
  mkdirSync(join(config.workDir, 'types'), { recursive: true })
  writeIfChanged(join(config.workDir, 'types', 'api.d.ts'), apiDts(doc))
  if (api.output) {
    mkdirSync(dirname(api.output), { recursive: true })
    writeIfChanged(api.output, `${JSON.stringify(doc, null, 2)}\n`)
  }
  builtins.push(...(await apiDocsPages(config, doc, outDir)))
  return { builtins, validators }
}

/** The media types of `codecs` in src/hooks.ts, as the server matches them (the server checks the list itself). */
function codecTypes(codecs: unknown): string[] {
  if (!Array.isArray(codecs)) return []
  const list: unknown[] = codecs
  return list.flatMap((c) => {
    const type: unknown = typeof c === 'object' && c !== null ? Reflect.get(c, 'type') : undefined
    return typeof type === 'string' ? [mediaType(type)] : []
  })
}

/** `src/channels/<name>.ts` (the modules in `dir`, the app's `channelsDir`): one realtime channel each. */
export const channelFiles = (dir: string): { name: string; file: string }[] => moduleFiles(dir)

/** A preference as the build sees it. */
interface DeclaredPreference {
  name: string
  values: string[]
  default: string
  attribute: string
}

// A generated module registers preferences while it loads. Keep that short global step
// exclusive even when separate apps compile and prerender concurrently.
let reading = Promise.resolve()
async function readDeclarations(entry: string) {
  const previous = reading
  const next = Promise.withResolvers<void>()
  reading = next.promise
  await previous
  try {
    return await registered(entry)
  } finally {
    next.resolve()
  }
}

/**
 * What the app declares at module level, read from the server bundle's registries (only when the bundle has one):
 * its preferences (`preference()` from `fyrqo/store`) and the stores that reflect fields (`persist.reflect`).
 */
async function declarations(
  outputs: readonly { path: string; text: () => Promise<string> }[],
  entry: string,
): Promise<{ preferences: DeclaredPreference[]; reflected: ReflectedStore[] }> {
  const keys = [PREFERENCES_KEY, REFLECT_KEY]
  const used = new Set<symbol>()
  for (const o of outputs) {
    const text = await o.text()
    for (const key of keys) if (key.description && text.includes(key.description)) used.add(key)
  }
  if (used.size === 0) return { preferences: [], reflected: [] }
  return readDeclarations(entry)
}
async function registered(entry: string) {
  const keys = [PREFERENCES_KEY, REFLECT_KEY]
  // A dev rebuild: only what this build declares.
  for (const key of keys) Reflect.set(globalThis, key, new Map())
  await import(entry)
  const entries = (key: symbol): [unknown, unknown][] => {
    const found: unknown = Reflect.get(globalThis, key)
    return found instanceof Map ? [...found.entries()] : []
  }
  const text = (v: unknown): v is string => typeof v === 'string'
  const preferences = entries(PREFERENCES_KEY).flatMap(([, p]) =>
    isRecord(p) &&
    text(p.name) &&
    text(p.default) &&
    text(p.attribute) &&
    Array.isArray(p.values) &&
    p.values.every(text)
      ? [{ name: p.name, values: [...p.values], default: p.default, attribute: p.attribute }]
      : [],
  )
  const reflected = entries(REFLECT_KEY).flatMap(([id, persist]) =>
    text(id) && isRecord(persist) ? [{ id, persist }] : [],
  )
  return { preferences, reflected }
}

/** Builds server and client bundles into `outDir/server` and `outDir/client`. */
export async function build(
  config: ResolvedConfig,
  options: BuildOptions = {},
): Promise<BuildResult> {
  assertSources(config.root, config.srcDir, config.typescript, config.workDir)
  writeElementTypes(config)
  writeAppTypes(
    config.workDir,
    {
      hooksFile: hooksModule(config.hooksFile),
      data: dataForTypes(config),
    },
    Object.keys(config.app.api?.security ?? {}),
  )
  writePluginTypes(
    config.workDir,
    config.root,
    config.plugins,
    config.service?.entry ? [config.service.entry] : [],
    config.service ? [config.service.name] : [],
    config.service?.pluginSelection,
  )
  // Public variables are part of the build: both bundles inline them, so a required one must be set now.
  const buildEnv = options.env ?? process.env
  writeEnvTypes(config.workDir, config.env)
  assertPublicEnv(config.env, buildEnv)
  const env = publicEnv(config.env, buildEnv)
  const target = options.dev || options.inProcess ? 'host' : rustTarget(config)
  const crates = findCrates(config.root, config.backend.crate, target)
  const endpoints = rustApiFiles(config, crates, (message) => warnOnce(config.root, message))
  const kvNote = workersKvNote(config)
  if (kvNote) warnOnce(config.root, kvNote)
  // Before bundling: a build that fails later still updates the route types.
  if (config.routes.types)
    await writeRouteTypes(config.workDir, config.routesDir, {
      channels: channelFiles(config.channelsDir),
      rust: crates.length > 0,
      endpoints,
      apiBase: config.api.base,
      jobs: jobFiles(config),
      hooksFile: config.hooksFile,
    })
  // From the documents `fyrqo sync` kept: a build never fetches one.
  for (const c of await syncClients(config, { offline: true }))
    if (c.warning) console.warn(`[fyrqo] clients.${c.name}: ${c.warning}`)
  const dev = options.dev ?? false
  const live = dev && options.devClient !== undefined
  const outDir = options.outDir ?? config.outDir
  // Dev builds keep their generated entries next to their output, so a dev server and a
  // production build (or two dev servers) never write the same files.
  const genDir =
    options.outDir && dev ? join(outDir, 'generated') : join(config.workDir, 'generated')
  const serverDir = join(outDir, 'server')
  const clientDir = join(outDir, 'client')
  // Hashed build files live in this folder of the client output, served at `assetsPrefix`.
  const { assetsPrefix } = config
  const assetDir = assetsPrefix.slice(1, -1)
  // Again, by where the folder really is now: the config was checked when it was read, and a dev session or a
  // caller's own folder never was. Those may be inside `workDir` (`.fyrqo/dev/<pid>`), which the config's may not.
  checkOutDir(config, outDir, true)
  if (!options.staged) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(serverDir, { recursive: true })
  mkdirSync(clientDir, { recursive: true })

  // Translation: every message from the code, the catalogs brought in step (the build extracts),
  // then compiled. Each message's id is its place in the extraction, the same in both bundles.
  const i18n = config.i18n
  // Links never localize the app's API folders, wherever they are (`/api`, `/v1`): found here, not assumed.
  const translated = i18n
    ? await scanRoutes(config.routesDir, {
        endpoints,
        apiBase: config.api.base,
        routes: config.backend.routes,
      })
    : undefined
  const unlocalized =
    i18n && translated ? [...endpointPrefixes(translated.routes), ...i18n.unlocalized] : []
  let pathTranslations: ReturnType<typeof translatedPatterns>
  let extraction: Extraction | undefined
  let catalogs: Record<string, (Entry | null)[]> = {}
  if (i18n) {
    for (const warning of localeWarnings(i18n)) console.warn(`  [fyrqo] i18n: ${warning}`)
    const pathCheck = pathCheckWarning(config, i18n)
    if (pathCheck) console.warn(`  [fyrqo] i18n: ${pathCheck}`)
    extraction = await extractProject(config, i18n, undefined, translated)
    const synced = syncCatalogs(i18n, extraction.messages)
    const compiled = compileCatalogs(
      i18n,
      extraction.messages,
      new Map(synced.map((c) => [c.locale, c.file])),
      dev,
    )
    catalogs = compiled.catalogs
    if (i18n.translatePaths && translated)
      pathTranslations = translatedPatterns(
        i18n,
        extraction,
        catalogs,
        translated.routes.filter((r) => r.page).map((r) => r.pattern),
        unlocalized,
      )
    for (const p of compiled.report.problems) console.warn(`  [fyrqo] i18n: ${p}`)
    const missing = Object.entries(compiled.report.missing)
    if (i18n.missing === 'error' && !dev && missing.length > 0)
      throw new Error(
        `[fyrqo] i18n: untranslated messages (missing: 'error'): ${missing.map(([l, n]) => `${l} ${n}`).join(', ')}. See \`fyrqo i18n status\`.`,
      )
    mkdirSync(join(config.workDir, 'types'), { recursive: true })
    writeIfChanged(join(config.workDir, 'types', 'i18n.d.ts'), localeTypes(i18n))
  }
  const i18nDefine = {
    __FYRQO_I18N_PATHS__: String(!!pathTranslations),
    __FYRQO_I18N_PAGES__: String(!!i18n && Object.keys(i18n.pages).length > 0),
    __FYRQO_I18N_ONE_ADDRESS__: String(!!i18n && besideSource(i18n)),
    ...(i18n
      ? { __FYRQO_I18N__: JSON.stringify(runtimeConfig(i18n, unlocalized, pathTranslations)) }
      : {}),
    // Where `preference()` keeps its values in the browser (the server reads the same cookie).
    __FYRQO_PREFERENCES__: JSON.stringify([
      config.preferences.cookie,
      config.preferences.maxAge,
      config.preferences.storageKey,
    ]),
  }
  const i18nCompile = i18n && extraction ? localizeOptions(config, i18n, extraction) : undefined
  /** Messages each client file uses: an island's catalog chunk covers its own code's. */
  const usedMessages = new Map<string, Set<string>>()

  // Images: imported ones are measured while bundling; `images.public` ones now. Both bundles get
  // the render options, so islands render the markup the server rendered.
  const images = options.images ?? new ImagePipeline(config.images, config.publicDir)
  const imageOptions = images.renderOptions(images.publicSources(config.publicAssets))
  const imageDefine = { __FYRQO_IMAGES__: JSON.stringify(imageOptions) }

  options.progress?.('bundling server modules')
  // 1. Server bundle. Compiling it also discovers islands and imported CSS.
  const discovered: [id: string, file: string][] = []
  const hooks: HooksFound = { uses: [], passing: [], files: appModules(), root: config.root }
  const reactive = reactiveModules(hooks.files)
  const cssFiles: string[] = []
  const onCss = (file: string): void => {
    if (!cssFiles.includes(file)) cssFiles.push(file)
  }
  const {
    file: entry,
    scan: routeScan,
    validators,
  } = await writeServerEntry(config, genDir, dev, endpoints)
  const rustLoader = await prepareRust(config, serverDir, options, crates)
  const host = serverHost(config, dev || options.inProcess === true)
  const browserOnly = browserElements(config.root)
  const serverConfig: BuildConfig = {
    entrypoints: [entry],
    outdir: serverDir,
    naming: 'app.js',
    target: options.inProcess && rustLoader.loader.kind === 'addon' ? 'bun' : host.target,
    ...(host.conditions ? { conditions: host.conditions } : {}),
    // Dev: error stacks point at your source files. The server's maps are never served.
    sourcemap: dev ? 'inline' : config.sourcemap === false ? 'none' : 'linked',
    format: 'esm',
    minify: !dev,
    // The files it read (what the dev server watches), and which islands each route reaches (the script inventory).
    metafile: true,
    define: {
      ...builtInEnv(dev),
      ...imageDefine,
      ...i18nDefine,
    },
    plugins: [
      testKitGuard(config.root),
      frameworkResolver(config.root),
      images.plugin(),
      rustImportPlugin(rustLoader.crates, rustLoader.loader),
      fyrqoPlugin({
        ...(dev && options.transforms ? { transform: options.transforms.begin('ssr') } : {}),
        mode: 'ssr',
        source: browserOnly.source,
        root: config.root,
        env,
        ...(i18nCompile ? { i18n: i18nCompile } : {}),
        routes: { dir: config.routesDir, checkIds: config.routes.checkIds },
        reactive,
        onIslands: (file, id) => discovered.push([id, file]),
        onHooks: (file, calls) => hooks.uses.push(...calls.map((call) => ({ file, ...call }))),
        onPassesOn: (file) => hooks.passing.push(file),
        onCss,
      }),
      ...host.plugins,
    ],
    throw: false,
  }
  const { server, packages } =
    dev && options.packages && serverConfig.target !== 'browser'
      ? {
          server:
            live && options.modules
              ? await options.modules.bundle(serverConfig, routeScan, options.packages)
              : await options.packages.bundle(serverConfig),
          packages: undefined,
        }
      : await bundleServerPackages(serverConfig, config, { ...options, outDir })
  if (!server.success) fail('Server build', server.logs)
  const misplaced = host.check(server, entry)
  if (misplaced) refuse(clientDir, misplaced)
  // A service's runtime imports of another service's code (RFC 0031 §3): the app's `isolation` decides.
  if (config.service && config.service.isolation !== 'off' && server.metafile) {
    const message = isolationMessage(config, server.metafile, entry, await serviceOwners(config))
    if (message && config.service.isolation === 'error') refuse(clientDir, `[fyrqo] ${message}`)
    if (message) console.warn(`  [fyrqo] ${message}`)
  }
  const inputs = new Set<string>()
  // Bun records inputs relative to the process even when --root sets the output layout.
  const read = (metafile: BuildMetafile | undefined, browser?: Set<string>): void => {
    for (const key of Object.keys(metafile?.inputs ?? {}).map(inputFile))
      if (!key.includes(':') || isAbsolute(key)) {
        const path = resolve(key)
        inputs.add(path)
        browser?.add(path)
      }
  }
  read(server.metafile)

  // API endpoints import layouts for their rules. Only an HTML route or boundary can mount their UI.
  const apiOnly =
    routeScan.routes.length > 0 &&
    !routeScan.notFound &&
    !routeScan.fallbacks.length &&
    routeScan.routes.every((r) => !r.page && !r.error && !r.notFound)
  // Async reads can finish in any order. Bun assigns shared chunks by entry order, and
  // the router hashes the serialized manifest. Use the same project-relative order for both.
  const islands = new Map(
    apiOnly ? [] : discovered.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
  const hookIslands = reportHooks(apiOnly ? { ...hooks, uses: [] } : hooks, options.told)

  const cssGraph = importGraph(server.metafile, process.cwd())
  const sources = cssSources(routeScan, config.routesDir)
  const elements = apiOnly ? undefined : elementEntries(config, cssGraph, routeScan.routes, islands)
  options.progress?.('bundling browser modules')
  // 2. Client islands: one entry per island module, shared chunks split out.
  const manifestIslands: Record<string, string> = {}
  let sizes: BuildResult['sizes'] = []
  const compressed = dev ? undefined : compressedSizes(config.workDir)
  // The client router shares chunks (and so signals and stores) with the islands.
  const nav = apiOnly ? undefined : config.app.navigation
  // Bun derives [dir]/[name] from the entry argument. Resolve a root-level virtual entry to
  // the router source so hashes, import paths and source-map offsets stay exactly as bundled.
  const router =
    nav && nav !== 'document'
      ? {
          entry: join(config.root, 'fyrqo-router.fyrqo'),
          file: Bun.resolveSync('#dom/router', here),
        }
      : undefined
  let routerUrl: string | undefined
  /** The client files' imports, by URL: the chunks each island and the router load (the script inventory). */
  let clientGraph = clientImports(undefined)
  /** Text files of the browser build: searched for the values of server variables. */
  const scan = config.env.scan ? secrets(config.env, config.root, buildEnv) : []
  const browserFiles: { file: string; text: string }[] = []
  const clientInputs = new Set<string>()
  /** What the browser's modules import: some of it only in event handlers, which the server's do not have. */
  let browserGraph: ImportGraph = new Map()
  // A server edit can change the discovered islands. Reuse only if the browser entry points,
  // public definitions and scan inputs still match. Locale extraction spans both graphs.
  const key =
    dev && !i18n
      ? Bun.SHA256.hash(JSON.stringify([[...islands], nav, env, imageDefine, scan]), 'hex')
      : ''
  const reuse = key && options.reuse?.browser.key === key ? options.reuse : undefined
  let browser = reuse?.browser
  if (reuse) {
    Object.assign(manifestIslands, reuse.browser.islands)
    routerUrl = reuse.browser.router
    browserGraph = reuse.browser.graph
    for (const file of reuse.inputs) {
      inputs.add(file)
      clientInputs.add(file)
    }
    const shared = live && !config.plugins.some((p) => p.build?.files)
    reuseFiles(reuse.browser.files, reuse.dir, clientDir, shared)
  } else if (islands.size > 0 || router) {
    /** Variables only the server has, read by modules of the browser build. */
    const serverEnv = new Map<string, string[]>()
    const cuts = new RouteCuts()
    const serverOnly = { root: config.root, dirs: config.serverOnly.dirs }
    const files = new UrlFiles({ ...serverOnly, clientDir, assetDir })
    const transform = dev ? options.transforms?.begin('dom') : undefined
    const browserConfig = (script?: UrlScript): BuildConfig => ({
      entrypoints: script
        ? [script.file]
        : [...new Set(islands.values()), ...(router ? [router.entry] : [])],
      root: config.root,
      outdir: clientDir,
      // The compiler substitutes only the explicit public values.
      env: 'disable',
      target: 'browser',
      format: script?.classic ? 'iife' : 'esm',
      splitting: !script,
      minify: !dev,
      // `hidden`: maps without the comment that links them, moved out of the served files below.
      sourcemap: dev
        ? 'inline'
        : config.sourcemap === 'hidden'
          ? 'external'
          : config.sourcemap
            ? 'linked'
            : 'none',
      // The import graph as the bundler resolved it: what the server-only check walks.
      metafile: true,
      naming: {
        entry: `${assetDir}/${script ? '' : '[dir]/'}[name]-[hash].[ext]`,
        chunk: `${assetDir}/c-[hash].[ext]`,
        asset: `${assetDir}/a-[hash].[ext]`,
      },
      define: {
        ...builtInEnv(dev),
        ...BROWSER_DEFINE,
        ...imageDefine,
        ...i18nDefine,
        ...(script?.classic ? { 'import.meta.url': 'self.location.href' } : {}),
        // The router's code for pages with their own stylesheets ships only when they have them.
        __FYRQO_CSS_SPLIT__: String(config.css.split && !dev),
      },
      plugins: [
        ...(elements ? [elements.plugin] : []),
        frameworkResolver(config.root, router),
        images.plugin(),
        rustClientGuard(),
        workerClientGuard(
          (config.adapter?.serverOnly ?? []).map((f) => join(config.srcDir, f)),
          config.root,
        ),
        builtinGuard(),
        files.plugin(),
        fyrqoPlugin({
          ...(transform ? { transform } : {}),
          mode: 'dom',
          output: files.rewrite,
          root: config.root,
          env,
          reactive,
          onServerEnv: (file, reads) => serverEnv.set(file, reads),
          onCss,
          cuts,
          ...(i18nCompile
            ? {
                i18n: i18nCompile,
                onMessages: (file: string, found: { key: string }[]) =>
                  usedMessages.set(file, new Set(found.map((m) => m.key))),
              }
            : {}),
        }),
      ],
      throw: false,
    })
    const client = await files.bundle(browserConfig, cuts)
    if (!client.success) fail('Client build', client.logs)
    read(client.metafile, clientInputs)
    for (const file of files.copies.keys()) {
      inputs.add(file)
      clientInputs.add(file)
    }
    if (!client.metafile)
      refuse(
        clientDir,
        '[fyrqo] The bundler returned no import graph, so server-only modules cannot be checked. Update Bun.',
      )
    const reaches = [
      ...serverOnlyReaches(client.metafile, [...islands.values()], serverOnly),
      ...serverOnlyReaches(client.metafile, files.scripts, { ...serverOnly, label: 'new URL(…)' }),
      ...files.reaches,
    ]
    if (reaches.length > 0) refuse(clientDir, serverOnlyMessage(reaches))
    browserGraph = importGraph(client.metafile, process.cwd())
    // The modules of the elements on a page are loaded by an entry of its own: nothing on the page imports it.
    for (const { page, pattern } of routeScan.routes) {
      const entry = islands.get(elementsId(pattern))
      if (page && entry) browserGraph.set(page, [...(browserGraph.get(page) ?? []), entry])
    }
    if (serverEnv.size > 0)
      refuse(
        clientDir,
        serverEnvMessage(
          [...serverEnv].map(([file, reads]) => ({
            file: relative(config.root, file).split('\\').join('/'),
            reads,
          })),
          config.env.publicPrefix,
        ),
      )
    if (scan.length) {
      const text = client.outputs
        .map((o) => o.path)
        .filter((path) => /\.(js|css|json|map|html|svg|txt)$/.test(path))
      for (const path of [...text, ...files.copies.values()])
        browserFiles.push({ file: relative(clientDir, path), text: await Bun.file(path).text() })
    }
    // Scanned for secrets above like the rest; then out of what is served.
    if (!dev && config.sourcemap === 'hidden')
      hideMaps(client.outputs, clientDir, join(outDir, SOURCEMAP_DIR, 'client'))
    // An entry named cart must never pick the output of cart-extra, or depend on bundler order.
    const entries = new Map<string, string>()
    for (const [output, info] of Object.entries(client.metafile.outputs)) {
      if (info.entryPoint && output.endsWith('.js'))
        entries.set(resolve(info.entryPoint), resolve(clientDir, output))
    }
    for (const [id, file] of islands) {
      const path = entries.get(file)
      if (!path) throw new Error(`No client output for island ${id}`)
      manifestIslands[id] = `/${relative(clientDir, path).split('\\').join('/')}`
    }
    if (router) {
      const path = entries.get(router.file)
      if (!path) throw new Error('No client output for the router')
      routerUrl = `/${relative(clientDir, path).split('\\').join('/')}`
    }
    // Stack lookup needs the generated names even with translations. An empty key still prevents reuse.
    if (dev)
      browser = {
        key,
        islands: manifestIslands,
        router: routerUrl,
        files: [...client.outputs.map((o) => o.path), ...files.copies.values()].map((path) =>
          relative(clientDir, path),
        ),
        graph: browserGraph,
      }
    elements?.analyze(client.metafile, manifestIslands, options.loading)
    if (!dev) clientGraph = clientImports(client.metafile)
    if (compressed) {
      options.progress?.('measuring compressed JavaScript')
      sizes = await compressed.scripts(client.outputs, clientDir, options.progress)
      if (options.loading)
        for (const file of client.outputs) {
          if (file.path.endsWith('.map'))
            options.loading.maps.push({
              file: `/${relative(clientDir, file.path).split('\\').join('/')}`,
              bytes: file.size,
              private: config.sourcemap === 'hidden',
            })
        }
    }
  }

  // 3. Island loader, inlined into pages that use islands.
  const loader = islands.size
    ? (live && options.previous?.styles.manifest.loader) ||
      (await islandLoader(config, router !== undefined))
    : ''

  browserOnly.check(clientInputs)

  // 3b. Before-paint scripts: the stores' `persist.reflect`, then `app.beforePaint`. Browser code too, so the
  // secret scan below reads them.
  // Each dev generation already has a unique path. Discovery and serving must evaluate it once.
  const entryModule =
    join(serverDir, 'app.js') + (dev && options.outDir ? '' : `?build=${performance.now()}`)
  const load = <T>(run: () => Promise<T>): Promise<T> => loadServer(run, serverConfig, config.root)
  const { preferences, reflected } = await load(() => declarations(server.outputs, entryModule))
  const built: {
    serverPlugins?: unknown
    serverHooks?: object
    routes: RouteDef[]
    channels?: Record<string, object>
  } = await load(() => import(entryModule))
  if (config.plugins.length) verifyServerPlugins(config.plugins, built.serverPlugins)
  verifyHookLists(built.routes, built.serverHooks, built.channels)
  const reflection = reflectModule(reflected)
  const painted = await beforePaintScripts({
    ...config.beforePaint,
    ...(reflection ? { generated: [{ name: 'persist.reflect', source: reflection }] } : {}),
    root: config.root,
    dir: join(config.workDir, 'cache', 'before-paint'),
    define: { ...builtInEnv(dev), ...BROWSER_DEFINE },
    plugins: [frameworkResolver(config.root), fyrqoPlugin({ mode: 'dom', root: config.root, env })],
  })
  for (const { where, code } of painted) browserFiles.push({ file: where, text: code })
  const beforePaint = painted.map((p) => p.code)
  if (loader) clientInputs.add(Bun.resolveSync('#dom/loader', here))

  options.progress?.('building styles and manifests')
  // 4. CSS: src/app.css plus every CSS file imported by components, in import order: one sheet, or with
  // `css.split` a shared one and one per route (the dev server keeps one).
  // In import order, the same on every build (not as the bundler happened to load the files).
  const appCss = join(config.srcDir, 'app.css')
  const first = existsSync(appCss) ? [appCss] : []
  const allCss = apiOnly ? [] : cssOrder(cssGraph, sources, first, cssFiles, browserGraph)
  let styles: Styles
  try {
    const previous =
      live && !config.css.transpile && !config.plugins.some((p) => p.build?.files)
        ? options.previous
        : undefined
    const cached = previous?.styles
    if (
      cached &&
      previous &&
      cached.entries.length === allCss.length &&
      allCss.every((entry, i) => entry === cached.entries[i])
    ) {
      reuseFiles(cached.sheet.outputs, previous.dir, clientDir, true)
      styles = cached.sheet
    } else {
      const plan =
        !apiOnly && config.css.split && !dev
          ? planCss(
              cssGraph,
              sources,
              first,
              allCss,
              config.css.shared,
              config.css.split === 'layout',
              browserGraph,
            )
          : undefined
      if (options.loading)
        options.loading.css = cssCoverage(
          config.root,
          sources,
          cssReach(cssGraph, browserGraph),
          allCss,
          first,
          plan?.shared,
          config.css.shared,
        )
      styles = await buildStyles({
        ...(compressed ? { measure: compressed.size } : {}),
        ...(options.loading?.css ? { report: options.loading.css } : {}),
        config,
        dev,
        clientDir,
        assetDir,
        assetsPrefix,
        files: allCss,
        ...(plan ? { plan, linkRoutes: hashesStyles(config.security, config.stage) } : {}),
      })
    }
  } catch (e) {
    fail('CSS build', [{ message: e instanceof Error ? e.message : String(e) }])
  }
  browserFiles.push(...styles.written)
  const { css, fonts, routeCss } = styles

  // 5. Manifest and the entry adapters import.
  const manifest: ClientManifest = {
    islands: manifestIslands,
    loader,
    ...(css ? { css } : {}),
    ...(Object.keys(routeCss).length > 0 ? { routeCss } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
    ...(beforePaint.length > 0 ? { beforePaint } : {}),
  }
  // Each island's catalog chunk per locale, preloaded with it.
  if (i18n && extraction && islands.size > 0) {
    const chunks = writeIslandChunks(
      clientDir,
      islands,
      config.root,
      usedMessages,
      extraction.ids,
      catalogs,
      underAssets(assetsPrefix, I18N_CHUNK_PREFIX),
      (file, code, locale) => {
        if (scan.length) browserFiles.push({ file, text: code })
        options.loading?.catalog(file, code, locale)
      },
      extraction.islandLocales,
    )
    if (Object.keys(chunks).length > 0) manifest.i18n = chunks
  }
  // A server variable's value in a browser file is a leak the import check could not see (a copied constant,
  // an imported JSON file): the build stops, naming the variable and the file, never the value.
  if (config.env.scan) {
    const leaked = findSecrets(browserFiles, scan)
    if (leaked.length > 0) refuse(clientDir, secretsMessage(leaked, config.env.publicPrefix))
  }

  if (routerUrl) {
    manifest.router = routerUrl
    // `+loading` pages, prerendered: the router shows them while the next page loads.
    const app = (await import(entryModule)) as {
      renderLoading?: () => { pattern: string; html: string }[]
    }
    // Which paths a page is for, as an expression that is ready to use: the router carries no rules of patterns.
    const pages = (app.renderLoading?.() ?? []).map(({ pattern, html }) => ({
      test: folderRegex(pattern).source,
      html,
    }))
    if (pages.length > 0) {
      const json = JSON.stringify(pages)
      const file = `loading-${Bun.hash(json).toString(36)}.json`
      mkdirSync(join(clientDir, assetDir), { recursive: true })
      writeFileSync(join(clientDir, assetDir, file), json)
      manifest.loading = `${assetsPrefix}${file}`
    }
    // Any change to client code gives a new id; the router then loads pages fully.
    const parts = [
      manifestIslands,
      routerUrl,
      loader,
      css,
      ...(manifest.routeCss ? [manifest.routeCss] : []),
      ...(manifest.i18n ? [manifest.i18n] : []),
    ]
    manifest.build = Bun.hash(JSON.stringify(parts)).toString(36)
  }
  const islandOptions = config.app.islands
  const budget = islandOptions?.sharedPreloadBytes ?? ISLAND_SHARED_PRELOAD_BYTES
  if (!dev && budget > 0 && (islandOptions?.preload ?? ISLAND_PRELOAD)) {
    const imports = sharedImports(manifest, clientGraph.direct, sizes, budget)
    if (imports) manifest.sharedImports = imports
  }
  // Subresource Integrity: a hash of every script and stylesheet, for the tags and for `import()` (an import map).
  // The script inventory lists the same hashes.
  const security = resolveSecurity(config.security)
  const fileHashes = dev ? undefined : integrityOf(clientDir, assetsPrefix)
  if (security.sri && fileHashes) Object.assign(manifest, fileHashes)
  // 6. OpenAPI document, API reference page, validation schemas for the Rust runtime; the jobs' options for it.
  const api = await apiArtifacts(config, serverDir, outDir, entryModule, validators)
  if (!dev)
    await writeJobsManifest(
      serverDir,
      join(serverDir, 'app.js'),
      config.portable || config.backend.runtime === 'rust',
      await queueNames(config),
    )
  // 7. App icons and PWA files; their tags join `head`, which both runtimes render.
  let generated = ''
  let manifestIcons: ManifestIcon[] = []
  if (config.icon) {
    const icons = await webIcons(
      config.icon,
      clientDir,
      join(config.workDir, 'cache', 'icons'),
      config.root,
    )
    generated += icons.head
    manifestIcons = icons.manifest
  }
  if (config.pwa) generated += writePwa(config.pwa, manifestIcons, clientDir, dev, assetsPrefix)
  const head = mergeHead(config.app.head ?? '', generated) + (live ? options.devClient : '')
  // 8. Translation and reader preferences: what both runtimes render them with.
  const baseOptions = {
    ...config.app,
    ...(dev && config.app.data ? { data: dataIn(config.root, config.app.data) } : {}),
    ...(apiOnly && !config.app.routes ? { routes: {} } : {}),
    ...(head ? { head } : {}),
    images: imageOptions,
    dev,
    // `server.fetch` bounds the app's own calls on every host, not only behind Fyrqo's server.
    ...(config.server.fetch ? { fetch: config.server.fetch } : {}),
    ...(api.builtins.length > 0 ? { builtins: api.builtins } : {}),
    ...(i18n && extraction
      ? {
          i18n: appI18nOptions(
            i18n,
            catalogs,
            headIds(extraction.messages),
            besideSource(i18n)
              ? staticLocaleScript(i18n, config.preferences.guardTimeout)
              : undefined,
            unlocalized,
            pathTranslations,
          ),
        }
      : {}),
    ...(preferences.length > 0
      ? {
          preferences: {
            cookie: config.preferences.cookie,
            maxAge: config.preferences.maxAge,
            declared: preferences,
            script: preferenceScript(preferences, config.preferences.storageKey),
          },
        }
      : {}),
  }
  if (!dev)
    writeLocaleManifest(
      config.workDir,
      baseOptions.i18n,
      routeScan.routes.filter((r) => r.page).map((r) => r.pattern),
      i18n?.edge === true,
    )
  // `security` and `headers`, resolved once for every host: the app, the file server and `_headers`.
  const headers = await resolveHeaderRules(
    config,
    manifest,
    baseOptions,
    dev ? 'dev' : config.stage,
  )
  // The script inventory, and what `security.report` compares pages with (never in dev).
  const inventory = fileHashes
    ? await scriptInventory({
        routes: routeScan.routes,
        server: server.metafile,
        cwd: process.cwd(),
        islands,
        manifest,
        imports: clientGraph.all,
        files: fileHashes.integrity ?? {},
        options: baseOptions,
        rules: headers,
        declared: security.scripts,
      })
    : undefined
  options.loading?.scripts(clientGraph, sizes)
  if (compressed && options.loading) await options.loading.measureCatalogs(compressed.size)
  let routeSizes: BuildResult['routeSizes']
  if (inventory) {
    writeInventory(outDir, inventory)
    routeSizes = writeSizes(
      config.workDir,
      inventory,
      manifest,
      clientGraph.direct,
      sizes,
      config.budgets.clientJs,
    )
  }
  const report = security.report
  const appOptions = {
    ...baseOptions,
    headers,
    ...(inventory && report
      ? {
          securityReport: {
            ...(typeof report === 'string' ? { url: report } : {}),
            ...(security.reportMaxEntries === undefined
              ? {}
              : { maxEntries: security.reportMaxEntries }),
            inventory,
          },
        }
      : {}),
  }
  // The file server caches the build's files for good wherever `assetsPrefix` puts them; `/_fyrqo/` is its default.
  const immutablePrefix =
    config.server.static?.immutablePrefix ??
    (assetsPrefix === ASSETS_PREFIX ? undefined : assetsPrefix)
  // Files a host serves itself get the `cache` of the config's `rules` too (a server answers its routes by them).
  const fileHeaders = [
    ...headers,
    ...ruleCacheRules(config.rules, {
      prefix: immutablePrefix ?? ASSETS_PREFIX,
      cacheControl: config.server.static?.immutableCacheControl ?? CACHE_IMMUTABLE,
    }),
  ]
  // A stored page names this build's files: the copies of another build are none of its own.
  if (!dev) manifest.cacheId = cacheId(config, serverDir, manifest, appOptions)
  if (!live)
    writeHost(config, serverDir, manifest, appOptions, immutablePrefix, fileHeaders, api.validators)

  options.progress?.('writing public assets')
  // 9. Public files, then the plugins' own (their build steps).
  // The dev server already serves public/ directly. Avoid cloning its contents on every save.
  if (!dev)
    copyPublic(config.publicDir, clientDir, config.publicAssets, options.loading?.publicAssets)
  await writePluginFiles(config.plugins, clientDir, {
    root: config.root,
    runtime: config.backend.runtime,
    dev,
  })
  // 10. Images: encoded through the cache (dev encodes each one when it is first requested).
  if (!dev) {
    try {
      const written = await images.write(clientDir, (m) => console.log(`  ${m}`))
      if (written > 0) images.prune()
    } finally {
      if (!options.images) images.close()
    }
  }

  compressed?.save()
  return {
    clientDir,
    ...(routeSizes ? { routeSizes } : {}),
    ...(browser ? { browser } : {}),
    serverEntry: join(serverDir, live ? 'app.js' : 'entry.js'),
    ...(dev
      ? {
          devStyles: {
            registries: preferences.length > 0 || reflected.length > 0,
            patterns:
              (reuse || (!browser && !options.reuse)) &&
              styles === options.previous?.styles.sheet &&
              !config.service &&
              !i18n &&
              !preferences.length &&
              !reflected.length &&
              !config.plugins.length
                ? affectedPages(cssGraph, entry, sources, options.edits ?? [])
                : undefined,
            options: appOptions,
            entries: allCss,
            sheet: styles,
            manifest,
            refresh: devStyles(
              { config, dev, clientDir, assetDir, assetsPrefix, files: allCss },
              scan,
            ),
          },
        }
      : {}),
    sizes,
    cssBytes: styles.bytes,
    builtins: api.builtins,
    headers,
    fileHeaders,
    head,
    inputs: [...inputs].filter((f) => !f.startsWith(genDir)),
    clientInputs: [...clientInputs].filter((f) => !f.startsWith(genDir)).sort(),
    serverInputs: [
      ...bundledFiles(server.metafile).filter((f) => !f.startsWith(genDir)),
      ...(packages?.folders ?? []).map((dir) => join(dir, 'package.json')),
    ],
    hookIslands,
    ...(packages ? { packages } : {}),
  }
}

/** Only packaged hosts read these files. The live server already has the same options in memory. */
function writeHost(
  config: ResolvedConfig,
  serverDir: string,
  manifest: ClientManifest,
  appOptions: AppOptions,
  immutablePrefix: string | undefined,
  fileHeaders: Required<HeaderRule>[],
  validators: string | undefined,
): void {
  const requiredEnv = requiredServerEnv(config.env)
  // What a TypeScript server with several workers would split (RFC 0026): said when it starts, not refused.
  const perProcess = perProcessState(config, servedChannels(config).length, jobFiles(config).length)
  const ownQueue = ownDrivers(config.hooksFile)('queue')
  for (const note of [
    serverlessNote(config),
    serverlessChannelsNote(
      config,
      servedChannels(config).map((c) => c.name),
    ),
    ...serverlessJobsNotes(config, jobFiles(config).length, ownQueue),
  ])
    if (note) console.warn(`  ${note}`)
  const serveOptions = {
    ...config.server,
    static: {
      ...config.server.static,
      ...(immutablePrefix === undefined ? {} : { immutablePrefix }),
      headers: fileHeaders,
      // Prerendered pages follow the app's rule, as rendered ones do.
      ...(config.app.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
    },
    // Checked when the server starts, on both runtimes.
    ...(requiredEnv.length > 0 ? { requiredEnv } : {}),
    ...(perProcess.length > 0 ? { perProcess } : {}),
  }
  // The same values as JSON, for the Rust runtime (and any other host).
  writeFileSync(join(serverDir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(serverDir, 'options.json'), JSON.stringify(appOptions))
  // Empty until the prerender step renders the copies of routes with `prerender` and `revalidate`.
  writeSeed(serverDir, {})
  writeFileSync(
    join(serverDir, 'serve.json'),
    JSON.stringify(serveOptions, (_k, v) => (v instanceof RegExp ? v.source : v)),
  )
  writeFileSync(
    join(serverDir, 'manifest.js'),
    `export const manifest = ${JSON.stringify(manifest)}\n`,
  )
  writeFileSync(
    join(serverDir, 'entry.js'),
    `import * as app from './app.js'
import { createApp, routes } from './app.js'
import { manifest } from './manifest.js'
import { seed } from './seed.js'
export { routes, manifest }
${validators ?? ''}/** \`src/channels/*\` modules (Cloudflare's channels Durable Object serves them), and whether what they send is checked. */
export const channels = app.channels
export const checksChannels = app.checksChannels
/** \`src/jobs/*\` modules: the adapters read their schedules. */
export const jobs = app.jobs
/** \`drivers\` in src/hooks.ts: Worker code outside a request makes its stores with them too. */
export const drivers = app.drivers
export const options = ${JSON.stringify(appOptions)}
/** Prerendered copies of routes with \`revalidate\`: the cache starts with them (\`prerender\` fills seed.js). */
export const handler = createApp(manifest, options, seed)
/** \`server\` from fyrqo.config: what @fyrqo/serve (or fyrqo-server) runs this app with. */
export const serveOptions = { ...${JSON.stringify(serveOptions, (_k, v) => (v instanceof RegExp ? v.source : v))}, compress: app.compressor }
/** WinterTC fetch handler: Cloudflare, Deno, Bun and @fyrqo/serve call this. */
export default {
  fetch(request, env, ctx) {
    return handler(request, { env, ctx, waitUntil: ctx && ctx.waitUntil ? (p) => ctx.waitUntil(p) : undefined, upgradeWebSocket: ctx && ctx.upgradeWebSocket })
  },
}
`,
  )
}

/** Prints the size report and throws when a budget is exceeded. */
export function checkBudgets(
  config: ResolvedConfig,
  result: BuildResult,
  log: (m: string) => void,
  files = false,
): void {
  const kb = (n: number): string => `${(n / 1024).toFixed(2)} KB`
  const totalBrotli = result.sizes.reduce((sum, s) => sum + s.brotli, 0)
  if (files) log('client JS (brotli):')
  if (result.sizes.length === 0) log('  none: every page ships 0 KB of JavaScript')
  if (files)
    for (const s of result.sizes) log(`  ${s.file.padEnd(56)} ${kb(s.brotli).padStart(10)}`)
  log(`client JS (brotli): ${kb(totalBrotli)} · files ${result.sizes.length}`)
  log(`css (brotli): ${kb(result.cssBytes)}`)
  const errors: string[] = []
  if (totalBrotli > config.budgets.clientJs * 1024)
    errors.push(`client JS ${kb(totalBrotli)} > budget ${config.budgets.clientJs} KB`)
  if (result.cssBytes > config.budgets.css * 1024)
    errors.push(`CSS ${kb(result.cssBytes)} > budget ${config.budgets.css} KB`)
  if (errors.length > 0) throw new Error(`Size budget exceeded:\n  ${errors.join('\n  ')}`)
}

export function ensureDir(file: string): void {
  mkdirSync(dirname(file), { recursive: true })
}

/** What the route lists left out, and the patterns that reach no route (a typo serves everything or nothing). */
function reportLists(config: ResolvedConfig, scan: ScanResult): void {
  const lists = config.backend.routes
  if (!lists) return
  const all = [...scan.routes, ...(scan.left ?? [])].map((r) => r.pattern)
  const channels = channelFiles(config.channelsDir).map((c) => CHANNEL_PREFIX + c.name)
  for (const path of unmatched(lists, [...all, ...channels]))
    console.warn(`[fyrqo] backend.routes: "${path}" matches no route`)
  const app = config.service ? `${config.service.name}: ` : ''
  if (scan.left?.length)
    console.log(
      `  ${app}routes: ${scan.routes.length} served, ${scan.left.length} left out (${describeLists(lists)})`,
    )
  const left = channels.filter((path) => !served(lists, path))
  if (left.length)
    console.log(
      `  ${app}channels: ${channels.length - left.length} served, ${left.length} left out (${left.join(', ')})`,
    )
}

/** Stage changed styles outside the served tree until they pass the same leak check as a full build. */
function devStyles(
  input: StylesInput & { config: ResolvedConfig },
  scan: ReturnType<typeof secrets>,
) {
  const clientDir = join(dirname(input.clientDir), 'styles')
  const { assetDir, config } = input
  return async () => {
    try {
      const result = await buildStyles({ ...input, clientDir })
      const found = findSecrets(result.written, scan)
      if (found.length) throw new BoundaryError(secretsMessage(found, config.env.publicPrefix))
      if (result.css && 'href' in result.css)
        cpSync(join(clientDir, assetDir), join(input.clientDir, assetDir), {
          recursive: true,
          force: false,
        })
      return result
    } finally {
      rmSync(clientDir, { recursive: true, force: true })
    }
  }
}
