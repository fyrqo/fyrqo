/**
 * `fyrqo build`: one app, or with `services` (RFC 0031 §3) each service into `dist/<name>/` (`fyrqo build billing`
 * builds one), each deployable alone with its adapter.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { builtEndpoints, endpointRules } from '#adapters/utils/endpoints'
import { BUILD_REPORT, CACHE_IMMUTABLE, SBOM_FILE } from '#config/defaults'
import { SERVICE_DOCUMENT_FILE, SERVICE_FILE } from '#config/defaults-services'
import { localizedRules } from '#i18n/static'
import type { RouteDef } from '#router'
import { buildRules } from '#router/rules'
import type { I18nOptions, RulesByPath } from '#spec'
import { writeAdapterTypes } from './adapter-types.ts'
import { sharedInConfig } from './addresses.ts'
import { browserFiles } from './browser-files.ts'
import { type BuildResult, build, checkBudgets } from './build.ts'
import { buildReport, type ReportMode } from './build-report.ts'
import type { Adapter, ConfigOverrides, ResolvedConfig } from './config.ts'
import { findCrates, rustTarget } from './crates.ts'
import { leavesRoutes, routesElsewhere } from './css-elsewhere.ts'
import { missingStylesNotes, pageStyleCheck } from './css-missing.ts'
import { extensionIcons, type ResolvedIcon, tauriIcons } from './icons.ts'
import { islandLines } from './island-report.ts'
import { saidSchedules } from './job-apps.ts'
import { appsInto, joinApps } from './join-apps.ts'
import { foreignPages, isStatic as isStaticHost } from './languages/hosts.ts'
import { LoadingReport } from './loading-report.ts'
import { generatePreviews } from './og.ts'
import { type Output, removeSingleBuild, stageOutput } from './output.ts'
import { checkPageBudgets } from './page-budgets.ts'
import { prerenderPages } from './prerender.ts'
import { hookNote } from './reactive-modules.ts'
import { buildNotes, checkRenderOptions, storeObjectNote } from './render-options.ts'
import { isNative } from './runtimes.ts'
import { buildRust, buildWorker, cargoBin, checkPortable, type RustWorkerOptions } from './rust.ts'
import { readCargo, writeAppSbom } from './sbom.ts'
import { packageNotes, servesBundle } from './server-packages.ts'
import { loadServices, writeServicesTypes } from './service-run.ts'
import { runApps, serviceContext } from './services.ts'
import { type SharedSchedules, schedulesNote } from './shared-schedules.ts'
import { refusals } from './trusted-types.ts'
import { serverlessHost } from './workers.ts'

/** What a build is asked for besides the config. */
export interface BuildCommandOptions {
  parallel?: number
  report?: ReportMode
  /** `--sbom`: the SBOM for this build. */
  sbom: boolean
  /** The `fyrqo` version, for the SBOM. */
  version: string
}

/** What a built service says about itself (`dist/<name>/service.json`): what `fyrqo start` and `start()` read. */
export interface BuiltService {
  name: string
  runtime: ResolvedConfig['backend']['runtime']
  /** The Rust server binary's name in `server/`. */
  binary: string
  /** Who runs the schedules of the jobs folder it shares with other apps. */
  schedules?: SharedSchedules
}

function writeService(config: ResolvedConfig, schedules: SharedSchedules | undefined): void {
  if (config.service) {
    const built: BuiltService = {
      name: config.service.name,
      runtime: config.backend.runtime,
      binary: config.rust.binary,
      ...(schedules ? { schedules } : {}),
    }
    writeFileSync(join(config.outDir, SERVICE_FILE), `${JSON.stringify(built, null, 2)}\n`)
  }
}

async function compile(
  config: ResolvedConfig,
  mode: ReportMode,
  progress: (phase: string) => void,
  log: (message: string) => void,
) {
  // A previous report must not describe a later summary, route-only or failed build.
  rmSync(join(config.workDir, 'loading.json'), { force: true })
  progress('checking routes and runtime compatibility')
  // \`portable: true\` or a Rust build: the app must stay translatable to the Rust runtime.
  const problem = isNative(config.backend.runtime)
    ? null
    : await checkPortable(config, process.env, false, log)
  if (problem) throw new Error(problem)
  const loading =
    mode === 'files' || config.budgets.routes ? new LoadingReport(mode === 'files') : undefined
  const result = await build(config, { progress, staged: true, ...(loading ? { loading } : {}) })
  return { result, loading }
}

/** The routes and options of the server entry just built, however often this process builds it. */
const builtApp = (
  file: string,
): Promise<{ routes: RouteDef[]; options?: { i18n?: I18nOptions } }> =>
  import(`${file}?check=${Date.now()}`)

function publicPages(routes: RouteDef[]): string[] {
  return routes
    .filter((r) => r.page && !r.page.action && !r.endpoint && !r.pattern.includes('['))
    .map((r) => r.pattern)
}

/** `revalidate.query` of each fixed page that has one. */
const pageQueries = (routes: RouteDef[], rules: readonly RulesByPath[] | undefined) =>
  Object.fromEntries(
    routes.flatMap((r) => {
      const query = r.page && buildRules(r, 'page', rules).revalidate?.query
      return query ? [[r.pattern, query]] : []
    }),
  )

/** Header rules for a host that sends the files itself: the app's, and what prerendered endpoints said of theirs. */
function fileRules(
  result: BuildResult,
  i18n: I18nOptions | undefined,
  prerendered: readonly string[],
) {
  const rules = localizedRules(result.fileHeaders, i18n, prerendered)
  return [...rules, ...endpointRules(builtEndpoints(dirname(result.serverEntry)), rules)]
}

/**
 * Builds one app (or one service's config) with its adapter: `fyrqo build` without `services`. `taken`: what the
 * services of this run have on their hosts. The output folder changes when all of it has succeeded.
 */
export async function buildApp(
  config: ResolvedConfig,
  options: BuildCommandOptions,
  taken = new Map<string, string>(),
): Promise<void> {
  const started = performance.now()
  const name = config.service ? ` ${config.service.name}` : ''
  console.log(
    `\n  fyrqo build${name} · ${config.backend.runtime} → ${relative(config.root, config.outDir)}`,
  )
  const output = stageOutput(config)
  try {
    const { packages } = await buildInto(output, config, options, taken, started)
    output.finish()
    for (const note of packageNotes(packages)) console.log(`  ${note}`)
  } catch (error) {
    throw output.discard(error)
  }
  console.log(`  done in ${Math.round(performance.now() - started)} ms\n`)
}

/** `css.missing`: pages that use classes whose rules only other routes load, in this build or outside of it. */
async function sayMissing(
  check: ReturnType<typeof pageStyleCheck>,
  config: ResolvedConfig,
  warn: (m: string) => void,
): Promise<void> {
  const { css, root } = config
  if (check.bare() && leavesRoutes(config)) check.elsewhere(await routesElsewhere(config, warn))
  const notes = missingStylesNotes(check.found(), root)
  if (css.missing === 'error' && notes.length > 0) throw new Error(notes.join('\n  '))
  for (const note of notes) warn(note)
}

/** What builds a server in Duoryn. It fails where none runs, before anything is built. */
async function inDuoryn(config: ResolvedConfig) {
  const build = await import('./duo-build.ts')
  await build.checkDuorynServer(config)
  return build
}

/** An app with Rust of its own has a Rust server behind the one in Duoryn, and everything but that program is its build. */
const behindDuoryn = (config: ResolvedConfig): ResolvedConfig =>
  findCrates(config.root, config.backend.crate, rustTarget(config)).length > 0
    ? { ...config, backend: { ...config.backend, runtime: 'rust' } }
    : config

/** The adapter of a build whose config names none. */
const ownAdapter = async (rust: boolean): Promise<Adapter> =>
  rust
    ? (await import('#adapters/rust')).rustAdapter()
    : (await import('#adapters/bun')).bunAdapter()

/** Makes the link previews of the pages in a folder. */
const previewsWith =
  (
    { root, workDir, app: { trailingSlash } }: ResolvedConfig,
    options: NonNullable<ResolvedConfig['og']>,
    progress: (phase: string) => void,
    log: (m: string) => void,
  ) =>
  async (clientDir: string, paths: string[]): Promise<void> => {
    progress('generating link previews')
    await generatePreviews({ root, workDir, clientDir, paths, options, trailingSlash, log })
  }

/** The icons an adapter can have drawn from `icon`. */
const iconsFor = (icon: ResolvedIcon, root: string) => ({
  tauri: (dir: string) => tauriIcons(icon, dir, root),
  extension: (dir: string) => extensionIcons(icon, dir, root),
})

/** Where the types of adapters say something. They are for editors, so a build goes on without them. */
const said = [
  (m: string): void => console.log(`  ${m}`),
  (m: string): void => console.warn(`  ${m}`),
] as const

/** Every step of a build, with `output` as the output folder. */
async function buildInto(
  output: Output,
  app: ResolvedConfig,
  options: BuildCommandOptions,
  taken: Map<string, string>,
  started: number,
): Promise<BuildResult> {
  const duoryn = app.backend.runtime === 'duoryn' ? await inDuoryn(app) : undefined
  const config = { ...(duoryn ? behindDuoryn(app) : app), outDir: output.dir }
  const { root, og } = config
  const log = (m: string): void => console.log(`  ${output.final(m)}`)
  const warn = (m: string): void => console.warn(`  ${output.final(m)}`)
  const mode = options.report ?? BUILD_REPORT
  const progress = (phase: string) =>
    log(`[${Math.round(performance.now() - started)} ms] ${phase}…`)
  await writeAdapterTypes([config], ...said)
  const { result, loading } = await compile(config, mode, progress, log)
  const report = buildReport(mode, log, result.routeSizes, loading)
  for (const use of result.hookIslands) log(hookNote(use))
  checkBudgets(config, result, log, mode === 'files')
  const rust = config.backend.runtime === 'rust'
  let whole = false
  const adapter =
    config.adapter ??
    (rust ? undefined : duoryn?.duorynAdapter(config, () => whole)) ??
    (await ownAdapter(rust))
  for (const note of config.leftOut ?? []) log(note)
  const isStatic = isStaticHost({ adapter, backend: config.backend })
  const { serverEntry, clientDir } = result
  const schedules = await saidSchedules(config)
  if (schedules) log(schedulesNote(schedules))
  const { routes, options: built } = await builtApp(serverEntry)
  const serverless = serverlessHost(config)
  const host = { ...(serverless ? { serverless } : {}), static: isStatic }
  checkRenderOptions(routes, host, warn, config.app.rules)
  if (!isStatic) for (const m of await buildNotes(config, routes, serverEntry)) log(m)
  report.routes(routes, config.app.rules, isStatic)
  for (const note of [storeObjectNote(config.app.cache), ...refusals(root, result)])
    if (note) warn(note)
  const styleCheck =
    config.css.missing && result.pageStyles && pageStyleCheck(result.pageStyles, clientDir)
  const rendering = styleCheck ? styleCheck.beside(report) : report
  // The Rust binary prerenders its own pages; adapter-static prerenders every page itself.
  const native = rust
    ? await buildRust(config, log, duoryn ? ['beside'] : [], rendering)
    : undefined
  const prerendered = native
    ? native.prerendered
    : isStatic
      ? []
      : await prerenderPages(serverEntry, clientDir, log, undefined, rendering, og?.site).catch(
          foreignPages(config),
        )
  const previews = og && previewsWith(config, og, progress, log)
  if (previews && prerendered.length > 0) await previews(clientDir, prerendered)
  const checkPages = async (): Promise<void> => {
    report.finish()
    if (styleCheck) await sayMissing(styleCheck, config, warn)
    checkPageBudgets(config.budgets, result.routeSizes, loading)
  }
  // Before the adapter, which can write outside the output folder (`.vercel/output`). A static site gets its pages there.
  if (!isStatic) await checkPages()
  const icon = config.icon
  if (duoryn) {
    progress('compiling the server in Duoryn')
    const made = await duoryn.buildDuoryn(config, serverEntry, prerendered, log)
    whole = made.whole
    if (made.change) await result.serverAgain?.(made.change)
  }
  progress(`packaging with ${adapter.name}`)
  await adapter.build({
    ...(isStatic ? { report: rendering, ...(og?.site ? { ogSite: og.site } : {}) } : {}),
    ...serviceContext(config.service, taken),
    ...(native
      ? {
          rust: {
            binary: native.binary,
            ...(native.beside ? { beside: true } : {}),
            appRs: join(config.rust.genDir, 'src', 'app.rs'),
            worker: (out: string, options?: RustWorkerOptions) =>
              buildWorker(config, out, log, options),
          },
        }
      : {}),
    root,
    outDir: config.outDir,
    finalPath: output.final,
    workDir: config.workDir,
    clientDir,
    srcDir: config.srcDir,
    assetsPrefix: config.assetsPrefix,
    ...(config.app.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
    serverEntry,
    pagePaths: publicPages(routes),
    pageQueries: pageQueries(routes, config.app.rules),
    prerendered,
    headers: fileRules(result, built?.i18n, prerendered),
    immutable: {
      prefix: config.server.static?.immutablePrefix ?? config.assetsPrefix,
      cacheControl: config.server.static?.immutableCacheControl ?? CACHE_IMMUTABLE,
    },
    ...(icon ? { icons: iconsFor(icon, root) } : {}),
    browser: browserFiles(config, process.env, result.clientInputs),
    ...(previews ? { previews } : {}),
    backend: { runtime: rust ? 'rust' : 'ts' },
    images: {
      loader: config.images.loader,
      widths: config.images.widths,
      quality: config.images.quality.loader,
      remote: config.images.remote,
    },
    log,
  })
  if (rust && duoryn) await duoryn.writeFileTable(config)
  if (isStatic) await checkPages()
  if (mode === 'files') writeReport(config, loading, log)
  if (config.sbom || options.sbom) writeSbom(config, options.version, result, native, log)
  writeService(config, schedules)
  return result
}

/** Writes the bill of materials. */
function writeSbom(
  config: ResolvedConfig,
  fyrqoVersion: string,
  { clientInputs, serverInputs }: BuildResult,
  native: Awaited<ReturnType<typeof buildRust>> | undefined,
  log: (m: string) => void,
): void {
  const file = join(config.outDir, SBOM_FILE)
  const client = writeAppSbom({
    root: config.root,
    file,
    clientInputs,
    // The bundle of a static site or a Rust server only makes pages during the build.
    serverInputs: servesBundle(config) ? serverInputs : (native?.beside ?? []),
    ...(native
      ? { rust: { binary: native.binary, ...readCargo(cargoBin(), native.manifest) } }
      : {}),
    fyrqoVersion,
  })
  const packages = client.join(', ') || 'no packages'
  log(`sbom → ${relative(config.root, file)} (browser build: ${packages})`)
}

/** The documents a service's reference page reads of the others: what changes them calls for its rebuild. */
const documentsOf = (config: ResolvedConfig): string =>
  Object.keys(config.services)
    .filter((n) => n !== config.service?.name)
    .map((n) => {
      const file = join(config.workDir, '..', n, SERVICE_DOCUMENT_FILE)
      return existsSync(file) ? readFileSync(file, 'utf8') : ''
    })
    .join('\n')

/**
 * `fyrqo build` with `services`: each one named (all without names), in the config's order, into `dist/<name>/`.
 * Full builds also write workspace types. A service whose reference page shows the others' documents is built
 * again when one of them changed during this build, so its switcher shows them as built.
 */
export async function buildServices(
  root: string,
  overrides: ConfigOverrides,
  names: readonly string[],
  options: BuildCommandOptions,
): Promise<void> {
  const { app, services } = await loadServices(root, 'production', overrides, names)
  appsInto(app.services)
  for (const { message, fix } of sharedInConfig(app, services))
    console.warn(`  [fyrqo] ${message}, so ${fix}`)
  // Each build writes local types. A partial build must never replace a complete client registry.
  if (!names.length) {
    await writeAdapterTypes([app, ...services], ...said)
    await writeServicesTypes(app, services)
  }
  const read = new Map<string, string>()
  const taken = new Map<string, string>()
  await runApps(services, options.parallel ?? 1, async (config) => {
    if (config.api.docs) read.set(config.service?.name ?? '', documentsOf(config))
    await buildApp(config, options, taken)
  })
  for (const config of services)
    if (config.api.docs && read.get(config.service?.name ?? '') !== documentsOf(config)) {
      console.log(
        `  ${config.service?.name}: another service's document changed; its reference page is built again`,
      )
      await buildApp(config, options, taken)
    }
  await joinApps(root, app.services, services)
  removeSingleBuild(app)
}

function writeReport(
  config: ResolvedConfig,
  loading: LoadingReport | undefined,
  log: (m: string) => void,
) {
  if (loading) {
    loading.write(config.workDir, config.sourcemap)
    for (const line of islandLines(loading.islands ?? [])) log(line)
    log(`loading details · ${relative(config.root, join(config.workDir, 'loading.json'))}`)
  }
}
