import { existsSync, type FSWatcher, rmSync, watch } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { DevTransforms } from '#compiler'
import { processEnv } from '#config'
import {
  BODY_LIMIT,
  CHANNEL_PREFIX,
  DEV_BATCH_MS,
  DEV_PATH_PREFIX,
  PREVIEW_HOST,
  PROFILE_TOKEN_ENV,
} from '#config/defaults'
import { isRecord } from '#config/guards'
import type { HeaderRule } from '#config/headers'
import type { JobsHost, Runner } from '#jobs'
import { isUpgraded, limitBody, nodeFiles, profileOf, profileResponse, serveStatic } from '#serve'
import { bunMemory, bunProfiler, bunUpgrader, bunWebSocket, withBunFile } from '#serve/bun'
import { decodedOr } from '#server'
import { BoundaryError, type BuildResult, build } from './build.ts'
import { colour } from './colour.ts'
import {
  type ConfigOverrides,
  type DevPlatform,
  loadConfig,
  type ResolvedConfig,
} from './config.ts'
import { findCrates } from './crates.ts'
import { swapStyles } from './css-build.ts'
import { buildMorph, devClient, MORPH_PATH, RELOAD_PATH } from './dev-client.ts'
import { devHosts, refuseHost } from './dev-hosts.ts'
import { DevModules } from './dev-modules.ts'
import { DevPackages } from './dev-packages.ts'
import { DevStack, STACK_PATH } from './dev-stack.ts'
import { TargetWatch } from './dev-targets.ts'
import {
  changeKind,
  changesStores,
  DevConfig,
  inputWatches,
  inside,
  type Schedule,
  watchSources,
} from './dev-watch.ts'
import { bindingsFor } from './env.ts'
import { developmentDrafts } from './i18n/background.ts'
import { ImagePipeline } from './images/index.ts'
import { listen, movedNote } from './listen.ts'
import { servedChannels } from './modules.ts'
import { publicFiles } from './public-assets.ts'
import { hookNote } from './reactive-modules.ts'
import { buildAddon, checkPortable } from './rust.ts'
import { releaseBuildModules, removeStaleSessions } from './sessions.ts'
import { typeGenerators } from './type-generators.ts'
import { serverlessHost } from './workers.ts'

type Handler = ((request: Request, platform?: unknown) => Promise<Response>) & {
  jobs?: JobsHost
  /** `onStart` and `onStop` of the plugins and hooks (RFC 0031 §5). */
  start?(env: Record<string, unknown>): Promise<void>
  stop?(): Promise<void>
}

export { changeKind, inputWatches, isAppChange } from './dev-watch.ts'

/** What a dev app's requests need of the server they came through: upgrades and per-request timeouts. */
export interface DevSocketServer {
  remoteAddress?: string | undefined
  upgrade(request: Request, options: { data: DevSocket }): boolean
  timeout(request: Request, seconds: number): void
}

/** One app being developed (the app, or one service): its builds, watchers and requests. */
export interface DevApp {
  /** The service's name, or `''` for the app. */
  name: string
  /** `services.<name>.hosts`: on the shared port, requests for these hosts come here. */
  hosts: string[]
  /** All host names that it answers for, besides `localhost` and addresses. */
  readonly names: readonly string[]
  /** Its route list has `/<name>` in it: its addresses have the prefix without the shared port, too. */
  readonly prefixed: boolean
  /** Whether a path is one of its build's files, which pages ask for without the prefix `/<name>`. */
  built(path: string): boolean
  /** Its port when it listens on its own (`dev.servicePorts`): its `port`, else the dev port. */
  port: number
  portAttempts: number
  /** The live-update topic its open pages subscribe to. */
  topic: string
  /** Answers a request (`undefined`: upgraded to a WebSocket). */
  fetch(request: Request, srv: DevSocketServer): Promise<Response | undefined>
  /** Set once it is served: where its live updates go. */
  publish: (message: string) => void
  /** `onStop`, the platform, the session folder: what a dev server stops on exit. */
  stop(): Promise<void>
}

/** What `devApp` makes an app or a service from. */
export interface DevAppOptions {
  root: string
  overrides: ConfigOverrides
  initial?: ResolvedConfig
  generate?: ReturnType<typeof typeGenerators>
  /** A service of `services`: its config instead of the app's. */
  service?: string
  /** Before each line it logs: `''`, or the service's name. */
  label?: string
  /** After each good rebuild (the routes may have changed). */
  onBuilt?: () => void
}

/** `ctx.platform.waitUntil` in dev: the work runs behind the answer and its failure is logged, as on a server. */
const waitUntil = (work: Promise<unknown>): void => {
  Promise.resolve(work).catch((e: unknown) => console.error('[fyrqo] waitUntil task failed:', e))
}

/**
 * Sets one app (or one service) up for development: builds it, watches its sources and rebuilds on change, and
 * answers its requests. The caller serves it (`fetch`) and says where live updates go (`publish`).
 */
export async function devApp(options: DevAppOptions): Promise<DevApp> {
  const { root, overrides } = options
  const generate = options.generate ?? typeGenerators()
  const say = options.label ? `${options.label}: ` : ''
  const settings = new DevConfig(root, overrides, options.service)
  const compiled = new TargetWatch(root, options.service, (line) => console.log(`  ${say}${line}`))
  let config = await settings.read(options.initial)
  let assets = publicFiles(config, nodeFiles)
  const translations = developmentDrafts((message) => console.warn(say + message))
  // What the app's code sees of the process, as a built server gives it: a service has its own variables only.
  const variables = (): Record<string, string> =>
    config.service ? bindingsFor(config.env, process.env) : processEnv()
  let bindings = variables()
  // Kept across rebuilds: it encodes the files under `/_fyrqo/img/` (`img/` in `assetsPrefix`) when they are first requested.
  let images = new ImagePipeline(config.images, config.publicDir)
  let handler: Handler | null = null
  let jobsRunner: Runner | undefined
  let clientDir = ''
  /** `security` and `headers` for dev: pages and files alike. */
  let devHeaders: Required<HeaderRule>[] | undefined
  let buildError: string | null = null
  const transforms = new DevTransforms()
  const told = new Set<string>()
  /** What the last good build said about its islands by hook. */
  let hookNotes: Set<string> | undefined
  const stack = new DevStack()
  let packages = new DevPackages()
  let generation = 0
  let activeBuild: string | undefined
  let retired: string | undefined
  let styles: BuildResult['devStyles']
  let swaps = 0
  let reuse:
    | { browser: NonNullable<BuildResult['browser']>; dir: string; inputs: string[] }
    | undefined
  /** What the last good build read: files outside the watched folders get watchers of their own. */
  let inputs: string[] = []
  // Each dev server builds into its own folder, so several can run side by side with `fyrqo build`.
  const devRoot = join(config.workDir, 'dev')
  const session = join(devRoot, String(process.pid))
  const modules = new DevModules(join(session, 'modules'))
  removeStaleSessions(devRoot)
  const cleanup = (): void => rmSync(session, { recursive: true, force: true })
  process.once('exit', cleanup)
  const fail = (e: unknown): string => {
    const message = e instanceof Error ? e.message : String(e)
    console.error(`${colour('red', '✗')} ${say}${message}`)
    return e instanceof BoundaryError
      ? 'Browser output blocked. See the server terminal for details.'
      : message
  }

  // The adapter's platform (Cloudflare: local KV, D1, R2… through wrangler). One per dev server,
  // kept across rebuilds; replaced when its config file changes, the old one disposed after the swap.
  let platform: DevPlatform | undefined
  /** `env` in the hooks and `ctx.platform.env`. A Worker has its bindings and no variables of a process. */
  const envWith = (own: Record<string, string>): Record<string, unknown> => {
    const env = platform?.platform?.env
    if (!isRecord(env)) return own
    return config.service ? { ...own, ...env } : env
  }
  const platformFiles = new Set<string>()
  let stopped = false
  const watchedDirs = new Map<string, FSWatcher>()
  const startPlatform = async (): Promise<void> => {
    const adapter = config.adapter
    const log = (m: string): void => console.log(`  ${say}${m}`)
    try {
      await adapter?.types?.({ root, srcDir: config.srcDir, workDir: config.workDir, log })
    } catch (e) {
      fail(e)
    }
    let next: DevPlatform | undefined
    try {
      next = await adapter?.devPlatform?.({
        root,
        srcDir: config.srcDir,
        ...(config.app.data ? { data: config.app.data } : {}),
        workDir: config.workDir,
        sessionDir: join(session, 'platform'),
        ...(config.service ? { service: config.service } : {}),
        log,
      })
    } catch (e) {
      fail(e)
    }
    const old = platform
    platform = next
    for (const [dir, watcher] of watchedDirs) {
      if (next?.files?.some((f) => dirname(f) === dir)) continue
      watcher.close()
      watchedDirs.delete(dir)
    }
    platformFiles.clear()
    for (const f of next?.files ?? []) {
      platformFiles.add(f)
      const dir = dirname(f)
      if (watchedDirs.has(dir)) continue
      try {
        watchedDirs.set(
          dir,
          watch(dir, (_event, file) => {
            if (file && platformFiles.has(join(dir, basename(file)))) restartPlatform()
          }),
        )
      } catch {
        // Not watchable: changes need a restart.
      }
    }
    await old?.dispose().catch((e: unknown) => console.error('[fyrqo] dev platform:', e))
  }
  let platformChain = startPlatform()
  let platformTimer: ReturnType<typeof setTimeout> | undefined
  const restartPlatform = (): void => {
    if (stopped) return
    clearTimeout(platformTimer)
    platformTimer = setTimeout(() => {
      platformChain = platformChain.then(startPlatform).then(() => {
        // Open pages show what the new bindings give.
        if (!stopped) app.publish(JSON.stringify({ type: 'reload' }))
      })
    }, 100)
  }

  // `rust:` imports: the addon is rebuilt only when Rust sources change (cargo is incremental).
  let addon: string | undefined
  let rustDirty = true
  let rustError: string | null = null
  const rebuildAddon = async (): Promise<void> => {
    if (!rustDirty) return
    rustDirty = false
    try {
      const crates = findCrates(root, config.backend.crate, 'host')
      // A new file each time: a loaded addon can't be replaced in-process.
      addon = crates.some((c) => c.exports.length > 0)
        ? await buildAddon(config, crates, join(session, `addon-${generation + 1}.node`), {
            release: false,
            log: (m) => console.log(`  ${say}${m}`),
          })
        : undefined
      rustError = null
    } catch (e) {
      rustError = e instanceof Error ? e.message : String(e)
    }
  }

  /** Files changed since the last rebuild (absolute; `null`: the watcher did not say which). */
  const changed = new Set<string | null>()
  const generatorInput = (file: string) =>
    config.types?.inputs?.some((input) => resolve(root, input) === file)

  const rebuild = async (edits: string[] = []): Promise<void> => {
    const started = performance.now()
    console.log(`${say}building…`)
    await rebuildAddon()
    const outDir = join(session, String(++generation))
    try {
      const generated = await generate(config)
      if (generated) {
        edits = []
        // The full build below sees source files written during generation. Keep any new
        // generator inputs, config changes and events that arrive once bundling has started.
        for (const file of changed) {
          if (
            file &&
            inside(config.srcDir, file) &&
            /\.[cm]?[jt]sx?$/.test(file) &&
            !generatorInput(file) &&
            changeKind([file], config.service?.entry, settings.files) !== 'reload'
          )
            changed.delete(file)
        }
      }
      if (!edits.length || styles?.registries) modules.invalidate()
      const result = await build(config, {
        modules,
        edits,
        dev: true,
        devClient: devClient(null, options.service),
        transforms,
        told,
        packages,
        ...(edits.length && styles ? { previous: { styles, dir: clientDir } } : {}),
        ...(edits.length && reuse && edits.every((file) => !reuse?.inputs.includes(file))
          ? { reuse }
          : {}),
        outDir,
        images,
        ...(addon ? { addon } : {}),
      })
      const { createApp } = (await import(result.serverEntry)) as {
        createApp: (manifest: unknown, options: unknown) => Handler
      }
      if (!result.devStyles) throw new Error('Missing dev manifest')
      const invalid = rustError ?? (await checkPortable(config, process.env, true))
      if (invalid) throw new Error(invalid)
      const next = createApp(result.devStyles.manifest, result.devStyles.options)
      const current = variables()
      await platformChain
      // `onStop` of the last build's plugins and hooks, then `onStart` of this one's (RFC 0031 §5): one copy runs.
      await handler?.stop?.()
      try {
        await next.start?.(envWith(current))
      } catch (error) {
        await handler?.start?.(envWith(bindings))
        throw error
      }
      // Jobs (`src/jobs`): this build's runner takes over from the last one's (a memory queue starts empty).
      await jobsRunner?.stop(0)
      bindings = current
      jobsRunner = next.jobs?.start({ ...platform?.platform, env: envWith(bindings) })
      // Commit the handler and its assets together. Keep one generation for pages already sent.
      const expired = retired
      retired = activeBuild
      handler = next
      devHeaders = result.fileHeaders
      activeBuild = outDir
      clientDir = result.clientDir
      stack.track(clientDir, result.browser?.files ?? [])
      reuse = result.browser
        ? { browser: result.browser, dir: clientDir, inputs: result.clientInputs }
        : undefined
      styles = result.devStyles
      swaps = 0
      inputs = result.inputs
      buildError = null
      if (expired) rmSync(expired, { recursive: true, force: true })
      const notes = new Set(result.hookIslands.map(hookNote))
      // An edit of a hook can make a component an island, and so send its props.
      for (const note of notes) if (hookNotes?.has(note) === false) console.log(`  ${say}${note}`)
      hookNotes = notes
      options.onBuilt?.()
      const { manifest, options: given } = result.devStyles
      compiled.look(
        { serverEntry: result.serverEntry, manifest, options: given },
        config.dev.targets,
      )
      console.log(
        `${colour('green', '✓')} ${say}built in ${Math.round(performance.now() - started)} ms`,
      )
    } catch (e) {
      buildError = fail(e)
    } finally {
      modules.finish(activeBuild === outDir)
      releaseBuildModules(outDir)
      // An async collection can fall behind rapid edits and retain hundreds of discarded
      // bundles. Finish a collection periodically, outside this build and its live update.
      if (generation % 16 === 0) setImmediate(() => Bun.gc(true))
      if (activeBuild !== outDir) rmSync(outDir, { recursive: true, force: true })
    }
  }

  await rebuild()

  /** The page morph (the client router's), for in-place updates: built once, on the first request. */
  let morphModule: Promise<string> | undefined

  // `server.profile` on in `dev` (`true`, or `{ dev: true }`): the dev process's memory, heap snapshots and CPU profiles.
  const profile = profileOf(config.server.profile, 'dev', process.env[PROFILE_TOKEN_ENV])
  const topic = options.service ? `reload:${options.service}` : 'reload'
  const app: DevApp = {
    name: options.service ?? '',
    hosts: config.service?.hosts ?? [],
    get names() {
      return devHosts(config)
    },
    get prefixed() {
      const own = `/${options.service}/`
      return !!config.backend.routes?.include?.some(({ path }) => `${path}/`.startsWith(own))
    },
    built: (path) =>
      (path.startsWith(CHANNEL_PREFIX) &&
        servedChannels(config).some((c) => CHANNEL_PREFIX + c.name === path)) ||
      (path.startsWith(config.assetsPrefix) &&
        (images.has(path) ||
          [activeBuild, retired].some(
            (dir) => dir && existsSync(join(dir, 'client', decodedOr(path))),
          ))),
    port: config.service?.port ?? config.port,
    portAttempts: config.portAttempts,
    topic,
    publish: () => {},
    async fetch(request, srv) {
      const url = new URL(request.url)
      // The platform's dev endpoints (Cloudflare: `/_fyrqo/dev/scheduled` runs a cron).
      if (url.pathname.startsWith(DEV_PATH_PREFIX)) {
        if (config.i18n?.editor && url.pathname === `${DEV_PATH_PREFIX}translations`) {
          const { translationEditor } = await import('./i18n/editor.ts')
          return translationEditor(config.i18n, request, srv.remoteAddress)
        }
        await platformChain
        const route = platform?.routes?.[url.pathname]
        if (route) return route(request)
      }
      if (profile && url.pathname === profile.path)
        return profileResponse(request, url, profile, {
          runtime: 'bun',
          memory: bunMemory,
          cpu: bunProfiler,
          untimed: () => srv.timeout(request, 0),
        })
      if (url.pathname === STACK_PATH) return stack.resolve(request, url)
      if (url.pathname === MORPH_PATH) {
        morphModule ??= buildMorph()
        return new Response(await morphModule, {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      }
      if (url.pathname === RELOAD_PATH) {
        return srv.upgrade(request, {
          data: { reload: topic, ...(buildError ? { error: buildError } : {}) },
        })
          ? undefined
          : new Response('Expected WebSocket', { status: 400 })
      }
      const image = await images.serve(url.pathname).catch((e: unknown) => {
        fail(e)
        return new Response('Image encoding failed', { status: 500 })
      })
      if (image) return image
      // Static files keep working while the build is broken: from the last good build, or
      // straight from public/ when no build has succeeded yet (favicon, images, fonts).
      // The build's files are cached as in production, wherever `assetsPrefix` puts them.
      const files = {
        immutablePrefix: config.assetsPrefix,
        ...(devHeaders ? { headers: devHeaders } : {}),
      }
      const prior = retired
      const file =
        (clientDir ? await serveStatic(request, { dir: clientDir, ...files }, nodeFiles) : null) ??
        (prior && url.pathname.startsWith(config.assetsPrefix)
          ? await serveStatic(request, { dir: join(prior, 'client'), ...files }, nodeFiles)
          : null) ??
        (await serveStatic(request, { dir: config.publicDir, ...files }, assets))
      if (file) return file
      const page = (request.headers.get('accept') ?? '').includes('text/html')
      // Keep prior pages available for the overlay. API requests must never silently run stale code.
      if (buildError && !(handler && page && request.method === 'GET')) {
        return page
          ? new Response(
              `<!doctype html><meta charset="utf-8"><title>Build error</title>${config.app.head ?? ''}<body style="background:#100c0a">${devClient(buildError, options.service)}`,
              { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } },
            )
          : new Response(`Build error: ${buildError}`, { status: 500 })
      }
      if (!handler) return new Response('Starting…', { status: 503 })
      const answer = handler
      // As the built server does it, so that an upload which works here works there. A serverless host has its own limit.
      const limit = serverlessHost(config)
        ? Number.POSITIVE_INFINITY
        : (config.server.limits?.bodyBytes ?? BODY_LIMIT)
      return withinLimit(request, limit, say, async (counted) => {
        await platformChain
        // Channels can upgrade to WebSocket in dev too.
        const response = await answer(counted, {
          waitUntil,
          ...platform?.platform,
          env: envWith(bindings),
          upgradeWebSocket: bunUpgrader(srv, request),
        })
        return isUpgraded(response) ? undefined : response
      })
    },
    async stop() {
      stopped = true
      compiled.stop()
      translations.cancel()
      clearTimeout(batchTimer)
      clearTimeout(platformTimer)
      rootWatcher.close()
      closeSources()
      for (const watcher of inputWatchers.values()) watcher.close()
      await Promise.allSettled([pending, platformChain])
      for (const watcher of watchedDirs.values()) watcher.close()
      await jobsRunner?.stop(0)
      images.close()
      modules.invalidate()
      process.off('exit', cleanup)
      // Local bindings run in workerd: stop it (and let `waitUntil` work finish) before leaving.
      await Promise.all([handler?.stop?.(), platform?.dispose()]).catch(() => {})
      cleanup()
    },
  }

  let batchTimer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  const inputWatchers = new Map<string, FSWatcher>()
  const inputNames = new Map<string, Set<string>>()
  const watchInputs = (): void => {
    const wanted = inputWatches(styles ? inputs.concat(styles.sheet.inputs) : inputs, [
      config.srcDir,
      config.publicDir,
      config.workDir,
    ])
    // Watch the parent even when an input is temporarily absent during a save.
    for (const input of [...settings.files, ...(config.types?.inputs ?? [])]) {
      const file = resolve(root, input)
      const dir = dirname(file)
      if (dir === root && /^fyrqo\.config\.[jt]s$/.test(basename(file))) continue
      if (inside(config.srcDir, file) || inside(config.publicDir, file)) continue
      const names = wanted.get(dir) ?? new Set<string>()
      names.add(basename(file))
      wanted.set(dir, names)
    }
    for (const [dir, w] of inputWatchers)
      if (!wanted.has(dir)) {
        w.close()
        inputWatchers.delete(dir)
      }
    inputNames.clear()
    for (const [dir, names] of wanted) {
      inputNames.set(dir, names)
      if (inputWatchers.has(dir)) continue
      try {
        inputWatchers.set(
          dir,
          watch(dir, (_event, file) => {
            if (file && inputNames.get(dir)?.has(basename(file)))
              schedule(join(dir, basename(file)))
          }),
        )
      } catch {
        // Not watchable: changes need a restart.
      }
    }
  }
  // A slow rebuild must finish before the next one replaces its handler and removes its files.
  let rebuilding = false
  const flushChanges = async (): Promise<void> => {
    if (rebuilding || !changed.size) return
    rebuilding = true
    try {
      const files = [...changed]
      changed.clear()
      let kind = changeKind(files, config.service?.entry, settings.files)
      if (kind === 'reload') {
        try {
          const next = await settings.read()
          if (stopped) return
          if (config.backend.crate !== next.backend.crate) rustDirty = true
          translations.cancel()
          config = next
          assets = publicFiles(config, nodeFiles)
          closeSources()
          closeSources = watchSources(config, schedule, markRust)
        } catch (e) {
          watchInputs()
          // The config (or the start file) is broken: the last good one runs on until it is fixed.
          buildError = fail(e)
          app.publish(JSON.stringify({ type: 'error', message: buildError }))
          return
        }
        packages = new DevPackages()
        images.close()
        images = new ImagePipeline(config.images, config.publicDir)
        // Publish once, after the new bindings and the new handler are both ready.
        clearTimeout(platformTimer)
        platformChain = platformChain.then(startPlatform)
      }
      let swap: { from: string; to: string } | undefined
      const current = styles
      if (
        kind !== 'reload' &&
        !buildError &&
        current &&
        swaps < 64 &&
        !files.some((file) => file && generatorInput(file)) &&
        // An image or font can belong to both JS and CSS. Only bypass the JS build
        // when the file is a stylesheet or used exclusively through CSS.
        files.every(
          (f) =>
            f && current.sheet.inputs.includes(f) && (f.endsWith('.css') || !inputs.includes(f)),
        )
      ) {
        kind = 'css'
        const start = performance.now()
        try {
          const sheet = await current.refresh()
          swap = swapStyles(current.manifest, sheet)
          current.sheet = sheet
          swaps++
          console.log(`${say}CSS updated in ${Math.round(performance.now() - start)} ms`)
        } catch (e) {
          buildError = fail(e)
        }
      } else {
        if (kind === 'css') kind = 'update'
        // Only a known code input can keep the last sheet. A new import can still change
        // the list or cascade order, which the build checks after resolving the module graph.
        const codeOnly =
          !buildError &&
          kind === 'update' &&
          files.every(
            (file): file is string =>
              file !== null &&
              /\.tsx?$/.test(file) &&
              inputs.includes(file) &&
              !styles?.sheet.inputs.includes(file),
          )
        await rebuild(codeOnly ? files : [])
        if (
          !buildError &&
          !stopped &&
          files.some((file) => file === null || !config.i18n || !inside(config.i18n.dir, file))
        )
          void translations.start(config)
      }
      if (stopped) return
      watchInputs()
      app.publish(
        JSON.stringify(
          buildError
            ? { type: 'error', message: buildError }
            : {
                type: kind,
                swap,
                ...(kind === 'update'
                  ? {
                      patterns: styles?.patterns,
                      stores: changesStores(files, reuse?.browser.graph ?? new Map()),
                    }
                  : {}),
              },
        ),
      )
    } finally {
      rebuilding = false
      if (changed.size) queueChanges()
    }
  }
  const queueChanges = (): void => {
    // One save can span several event loop turns. Keep the deadline fixed during a burst.
    if (stopped || batchTimer) return
    batchTimer = setTimeout(() => {
      batchTimer = undefined
      pending = flushChanges()
    }, DEV_BATCH_MS)
  }
  const schedule: Schedule = (file) => {
    if (stopped) return
    changed.add(file)
    if (!rebuilding) queueChanges()
  }
  const markRust = () => {
    rustDirty = true
  }
  let closeSources = watchSources(config, schedule, markRust)
  const rootWatcher = watch(root, (_event, file) => {
    if (file && /^fyrqo\.config\.[jt]s$/.test(file)) schedule(join(root, file))
  })
  watchInputs()
  if (!buildError) void translations.start(config)
  return app
}

/** The data of a dev server's WebSocket: a page's live updates (`reload`, its topic) or a channel's socket. */
export type DevSocket = { fyrqo?: unknown; reload?: string; error?: string } | undefined

/** `answer` for a request whose body is within the server's limit. The console says which option stopped a larger one. */
async function withinLimit(
  request: Request,
  limit: number,
  say: string,
  answer: (request: Request) => Promise<Response | undefined>,
): Promise<Response | undefined> {
  const body = limitBody(request, limit)
  const refuse = (response: Response): Response => {
    console.warn(
      `  ${say}${request.method} ${new URL(request.url).pathname}: 413, its body is larger than server.limits.bodyBytes (${limit})`,
    )
    return response
  }
  if (body instanceof Response) return refuse(body)
  try {
    const response = await answer(body.request)
    const refused = body.refused()
    return refused ? refuse(refused) : response
  } catch (e) {
    const refused = body.refused()
    if (refused) return refuse(refused)
    throw e
  }
}

/** Serves dev apps on one port: `pick` chooses the app of each request (and the request it gets). */
export function serveDev(
  pick: (request: Request) => { app: DevApp; request: Request } | undefined,
  port: number,
  options: { strict: boolean; attempts: number; host?: string | undefined },
): { server: ReturnType<typeof Bun.serve<DevSocket>>; port: number; moved: boolean } {
  return listen(
    (p) =>
      Bun.serve<DevSocket>({
        port: p,
        hostname: options.host ?? PREVIEW_HOST,
        // Each app holds its own limit (`withinLimit`).
        maxRequestBodySize: Number.MAX_SAFE_INTEGER,
        async fetch(request, srv) {
          // HTTP/1.0 without a Host header: the request has no address.
          const to = URL.canParse(request.url) ? pick(request) : undefined
          if (!to) return new Response('Not found', { status: 404 })
          const refusal = refuseHost(to.request, to.app.names, options.host ?? PREVIEW_HOST)
          if (refusal) return refusal
          srv.timeout(request, 0)
          // The server upgrades and times out the request it was given, whatever the app was handed.
          const answer = await to.app.fetch(to.request, {
            remoteAddress: srv.requestIP(request)?.address,
            upgrade: (_r, o) => srv.upgrade(request, o),
            timeout: (_r, s) => srv.timeout(request, s),
          })
          return answer && withBunFile(answer)
        },
        websocket: {
          // Those of the app's channels, all of them. They let a page's live updates be.
          ...bunWebSocket,
          open(ws) {
            if (ws.data?.reload === undefined) return bunWebSocket.open(ws)
            ws.subscribe(ws.data.reload)
            if (ws.data.error) ws.send(JSON.stringify({ type: 'error', message: ws.data.error }))
          },
        },
      }),
    port,
    { strict: options.strict, attempts: options.attempts },
  )
}

/** Stops the dev apps on SIGINT and SIGTERM, then leaves. */
export function stopOnSignals(apps: readonly DevApp[]): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      await Promise.race([Promise.all(apps.map((a) => a.stop())).catch(() => {}), Bun.sleep(5000)])
      process.exit(0)
    })
  }
}

/** Starts the dev server: rebuilds on change and live-reloads open pages. With `services`, every service. */
export async function dev(
  root: string,
  port?: number,
  strict = false,
  overrides: ConfigOverrides = {},
  service?: string,
  selection?: {
    host?: string | undefined
    names: readonly string[]
    parallel: number
    config?: ResolvedConfig
  },
): Promise<void> {
  const config = selection?.config ?? (await loadConfig(root, 'dev', overrides, service))
  if (!service && Object.keys(config.services).length > 0)
    return (await import('./dev-services.ts')).devServices(
      config,
      port,
      strict,
      overrides,
      selection,
    )
  const app = await devApp({ root, overrides, initial: config, ...(service ? { service } : {}) })
  stopOnSignals([app])
  const wanted = port ?? config.service?.port ?? app.port
  const listening = serveDev((request) => ({ app, request }), wanted, {
    host: selection?.host,
    strict,
    attempts: app.portAttempts,
  })
  const server = listening.server
  if (listening.moved) console.log(movedNote(wanted, listening.port))
  app.publish = (message) => server.publish(app.topic, message)
  console.log(
    `\n  ${colour('orange', 'fyrqo')} dev server ready at ${colour('cyan', server.url.href)}\n`,
  )
}
