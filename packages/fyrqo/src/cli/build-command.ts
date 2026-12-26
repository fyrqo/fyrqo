/**
 * `fyrqo build`: one app, or with `services` (RFC 0031 §3) each service into `dist/<name>/` (`fyrqo build billing`
 * builds one), each deployable alone with its adapter.
 */
import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { builtEndpoints, endpointRules } from '#adapters/utils/endpoints'
import { BUILD_REPORT, CACHE_IMMUTABLE, SBOM_FILE } from '#config/defaults'
import { SERVICE_DOCUMENT_FILE, SERVICE_FILE } from '#config/defaults-services'
import { isRecord } from '#config/guards'
import { localizedRules } from '#i18n/static'
import type { RouteDef } from '#router'
import { buildRules } from '#router/rules'
import type { I18nOptions, RulesByPath } from '#spec'
import { sharedInConfig } from './addresses.ts'
import { type BuildResult, build, checkBudgets } from './build.ts'
import { buildReport, type ReportMode } from './build-report.ts'
import type { ConfigOverrides, ResolvedConfig } from './config.ts'
import { type MissingStyles, missingStylesNotes, pageStyleCheck } from './css-missing.ts'
import { tauriIcons } from './icons.ts'
import { saidSchedules } from './job-apps.ts'
import { foreignPages } from './languages/hosts.ts'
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
import { refusedPolicies } from './trusted-types.ts'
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

/** `css.missing`: pages that use classes whose rules only other routes load. */
function sayMissing(
  missing: MissingStyles[],
  { css, root }: ResolvedConfig,
  warn: (m: string) => void,
): void {
  const notes = missingStylesNotes(missing, root)
  if (css.missing === 'error' && notes.length > 0) throw new Error(notes.join('\n  '))
  for (const note of notes) warn(note)
}

/** Every step of a build, with `output` as the output folder. */
async function buildInto(
  output: Output,
  app: ResolvedConfig,
  options: BuildCommandOptions,
  taken: Map<string, string>,
  started: number,
): Promise<BuildResult> {
  const config = { ...app, outDir: output.dir }
  const { root, og } = config
  const log = (m: string): void => console.log(`  ${output.final(m)}`)
  const warn = (m: string): void => console.warn(`  ${output.final(m)}`)
  const mode = options.report ?? BUILD_REPORT
  const progress = (phase: string) =>
    log(`[${Math.round(performance.now() - started)} ms] ${phase}…`)
  const { result, loading } = await compile(config, mode, progress, log)
  const report = buildReport(mode, log, result.routeSizes, loading)
  for (const use of result.hookIslands) log(hookNote(use))
  checkBudgets(config, result, log, mode === 'files')
  if (config.backend.runtime === 'duoryn') return buildDuoryn(config, result, log)
  const rust = config.backend.runtime === 'rust'
  const adapter =
    config.adapter ??
    (rust
      ? (await import('#adapters/rust')).rustAdapter()
      : (await import('#adapters/bun')).bunAdapter())
  const isStatic = adapter.name === 'fyrqo/adapters/static'
  const { serverEntry, clientDir } = result
  const schedules = await saidSchedules(config)
  if (schedules) log(schedulesNote(schedules))
  const { routes, options: built } = await builtApp(serverEntry)
  const serverless = serverlessHost(config)
  const host = { ...(serverless ? { serverless } : {}), static: isStatic }
  checkRenderOptions(routes, host, warn, config.app.rules)
  if (!isStatic) for (const m of await buildNotes(config, routes, serverEntry)) log(m)
  report.routes(routes, config.app.rules, isStatic)
  for (const note of [storeObjectNote(config.app.cache), refusedPolicies(root, result)])
    if (note) warn(note)
  const styleCheck =
    config.css.missing && result.pageStyles && pageStyleCheck(result.pageStyles, clientDir)
  const rendering = styleCheck ? styleCheck.beside(report) : report
  // The Rust binary prerenders its own pages; adapter-static prerenders every page itself.
  const native = rust ? await buildRust(config, log, [], rendering) : undefined
  const prerendered = native
    ? native.prerendered
    : isStatic
      ? []
      : await prerenderPages(serverEntry, clientDir, log, undefined, rendering, og?.site).catch(
          foreignPages(config),
        )
  const previews = og
    ? async (dir: string, paths: string[]) => {
        progress('generating link previews')
        await generatePreviews({
          root,
          workDir: config.workDir,
          clientDir: dir,
          paths,
          options: og,
          log,
        })
      }
    : undefined
  if (previews && prerendered.length > 0) await previews(clientDir, prerendered)
  const checkPages = (): void => {
    report.finish()
    if (styleCheck) sayMissing(styleCheck.found(), config, warn)
    checkPageBudgets(config.budgets, result.routeSizes, loading)
  }
  // Before the adapter, which can write outside the output folder (`.vercel/output`). A static site gets its pages there.
  if (!isStatic) checkPages()
  const icon = config.icon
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
    ...(icon ? { icons: { tauri: (dir: string) => tauriIcons(icon, dir, root) } } : {}),
    ...(previews ? { previews } : {}),
    backend: { runtime: config.backend.runtime },
    images: {
      loader: config.images.loader,
      widths: config.images.widths,
      quality: config.images.quality.loader,
      remote: config.images.remote,
    },
    log,
  })
  if (isStatic) checkPages()
  if (mode === 'files') writeReport(config, loading, log)
  if (config.sbom || options.sbom) writeSbom(config, options.version, result, native, log)
  writeService(config, schedules)
  return result
}

/** The trial of a server in Duoryn: the app's endpoints as one program, `server/app` in the output. */
async function buildDuoryn(
  config: ResolvedConfig,
  result: BuildResult,
  log: (m: string) => void,
): Promise<BuildResult> {
  const { serverEntry } = result
  const { routes } = await builtApp(serverEntry)
  const others = [
    ...routes.filter(({ page }) => page).map(({ pattern }) => `the page ${pattern}`),
    ...['hooks', 'plugins', 'jobs']
      .filter((name) => existsSync(join(config.srcDir, `${name}.ts`)))
      .map((name) => `${name}.ts`),
    ...(['i18n', 'session', 'cors', 'rules'] as const)
      .filter((name) => Reflect.get(config.app, name))
      .map((name) => `the option ${name}`),
  ]
  if (others.length)
    throw new Error(
      `[fyrqo] The trial of \`runtime: 'duoryn'\` has JSON endpoints alone. This app has ${others.join(', ')}.`,
    )
  const started = performance.now()
  const operations: unknown = JSON.parse(
    readFileSync(join(dirname(serverEntry), 'operations.json'), 'utf8'),
  )
  // It loads the type checker, which no other build has.
  const { buildDuoServer } = await import('./duo-server.ts')
  const program = await buildDuoServer(
    config,
    routes.map(({ id, pattern }) => ({ pattern, file: join(config.routesDir, id, '+server.ts') })),
    isRecord(operations) ? operations : {},
  )
  const to = join(dirname(serverEntry), 'app')
  copyFileSync(program, to)
  const size = (statSync(to).size / 1024).toFixed(0)
  log(
    `server in Duoryn → ${relative(config.root, to)} (${size} KB, ${Math.round(performance.now() - started)} ms)`,
  )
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
  for (const { message, fix } of sharedInConfig(app, services))
    console.warn(`  [fyrqo] ${message}, so ${fix}`)
  // Each build writes local types. A partial build must never replace a complete client registry.
  if (!names.length) await writeServicesTypes(app, services)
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
  removeSingleBuild(app)
}

function writeReport(
  config: ResolvedConfig,
  loading: LoadingReport | undefined,
  log: (m: string) => void,
) {
  if (loading) {
    loading.write(config.workDir, config.sourcemap)
    log(`loading details · ${relative(config.root, join(config.workDir, 'loading.json'))}`)
  }
}
