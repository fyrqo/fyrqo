import { type FSWatcher, realpathSync, rmSync, watch } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { DEV_PATH_PREFIX, PROFILE_TOKEN_ENV } from '#config/defaults'
import type { HeaderRule } from '#config/headers'
import type { JobsHost, Runner } from '#jobs'
import { isUpgraded, profileOf, profileResponse, serveStatic } from '#serve'
import { bunFiles, bunMemory, bunProfiler, bunUpgrader, bunWebSocket } from '#serve/bun'
import type { ClientManifest } from '#server'
import { build } from './build.ts'
import {
  type ConfigOverrides,
  type DevPlatform,
  loadConfig,
  type ResolvedConfig,
} from './config.ts'
import { findCrates } from './crates.ts'
import { type DevChange, devClient, MORPH_PATH, RELOAD_PATH } from './dev-client.ts'
import { resolveHeaderRules } from './headers.ts'
import { ImagePipeline } from './images/index.ts'
import { listen, movedNote } from './listen.ts'
import { buildAddon, checkPortable } from './rust.ts'
import { removeStaleSessions } from './sessions.ts'

type Handler = ((request: Request, platform?: unknown) => Promise<Response>) & {
  jobs?: JobsHost
  /** `onStart` and `onStop` of the plugins and hooks (RFC 0031 §5). */
  start?(env: Record<string, unknown>): Promise<void>
  stop?(): Promise<void>
}

/**
 * Whether a change the watcher of `dir` reports is the app's. A file in `workDir` is Fyrqo's own:
 * each build writes there, so when the folder is inside a watched one (`workDir: 'src/generated'`)
 * rebuilding for it would never end.
 */
export function isAppChange(workDir: string, dir: string, file: string | null): boolean {
  if (!file) return true
  const inWork = relative(workDir, join(dir, file))
  return inWork.startsWith('..') || isAbsolute(inWork)
}

const inside = (root: string, file: string): boolean => {
  const rel = relative(root, file)
  return rel === '' || !(rel.startsWith('..') || isAbsolute(rel))
}

/**
 * The files a build read that the dev server's folder watchers do not cover, by folder: a linked package
 * (`file:`, `link:`, a workspace), content imported from outside `src/`. Installed packages are left out:
 * they change only with an install.
 */
export function inputWatches(
  inputs: readonly string[],
  roots: readonly string[],
): Map<string, Set<string>> {
  const real = (f: string): string | null => {
    try {
      return realpathSync(f)
    } catch {
      return null
    }
  }
  const covered = roots.flatMap((r) => real(r) ?? [])
  const out = new Map<string, Set<string>>()
  for (const input of inputs) {
    const file = real(input)
    if (!file || file.split(sep).includes('node_modules')) continue
    if (covered.some((r) => inside(r, file))) continue
    const dir = dirname(file)
    const names = out.get(dir) ?? new Set<string>()
    names.add(basename(file))
    out.set(dir, names)
  }
  return out
}

/**
 * What open pages do after a rebuild for `files`: swap the stylesheets when only CSS changed, otherwise
 * update the page in place (islands whose code is the same keep their state). A config change reloads.
 */
export function changeKind(files: readonly (string | null)[]): DevChange {
  if (files.some((f) => f !== null && /(^|[\\/])fyrqo\.config\.[jt]s$/.test(f))) return 'reload'
  if (files.length > 0 && files.every((f) => f?.endsWith('.css'))) return 'css'
  return 'update'
}

/** Starts the dev server: rebuilds on change and live-reloads open pages. */
export async function dev(
  root: string,
  port?: number,
  strict = false,
  overrides: ConfigOverrides = {},
): Promise<void> {
  let config: ResolvedConfig = await loadConfig(root, 'dev', overrides)
  // Kept across rebuilds: it encodes the files under `/_fyrqo/img/` (`img/` in `assetsPrefix`) when they are first requested.
  let images = new ImagePipeline(config.images, config.publicDir)
  let handler: Handler | null = null
  let jobsRunner: Runner | undefined
  let clientDir = ''
  /** `security` and `headers` for dev: pages and files alike. */
  let devHeaders: Required<HeaderRule>[] | undefined
  let buildError: string | null = null
  let generation = 0
  /** What the last good build read: files outside the watched folders get watchers of their own. */
  let inputs: string[] = []
  // Each dev server builds into its own folder, so several can run side by side with `fyrqo build`.
  const devRoot = join(config.workDir, 'dev')
  const session = join(devRoot, String(process.pid))
  removeStaleSessions(devRoot)
  const cleanup = (): void => rmSync(session, { recursive: true, force: true })
  process.once('exit', cleanup)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
      // Local bindings run in workerd: stop it (and let `waitUntil` work finish) before leaving.
      await Promise.race([
        Promise.all([handler?.stop?.(), platform?.dispose()]).catch(() => {}),
        Bun.sleep(5000),
      ])
      cleanup()
      process.exit(0)
    })
  }

  // The adapter's platform (Cloudflare: local KV, D1, R2… through wrangler). One per dev server,
  // kept across rebuilds; replaced when its config file changes, the old one disposed after the swap.
  let platform: DevPlatform | undefined
  const platformFiles = new Set<string>()
  const watchedDirs = new Map<string, FSWatcher>()
  const startPlatform = async (): Promise<void> => {
    const adapter = config.adapter
    const log = (m: string): void => console.log(`  ${m}`)
    try {
      await adapter?.types?.({ root, srcDir: config.srcDir, workDir: config.workDir, log })
    } catch (e) {
      console.error(`\x1b[31m✗\x1b[0m ${e instanceof Error ? e.message : String(e)}`)
    }
    let next: DevPlatform | undefined
    try {
      next = await adapter?.devPlatform?.({
        root,
        srcDir: config.srcDir,
        ...(config.app.data ? { data: config.app.data } : {}),
        workDir: config.workDir,
        sessionDir: join(session, 'platform'),
        log,
      })
    } catch (e) {
      console.error(`\x1b[31m✗\x1b[0m ${e instanceof Error ? e.message : String(e)}`)
    }
    const old = platform
    platform = next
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
  let reloadPages: (() => void) | undefined
  let platformChain = startPlatform()
  const firstPlatform = platformChain
  let platformTimer: ReturnType<typeof setTimeout> | undefined
  const restartPlatform = (): void => {
    clearTimeout(platformTimer)
    platformTimer = setTimeout(() => {
      platformChain = platformChain.then(startPlatform).then(() => {
        // Open pages show what the new bindings give.
        reloadPages?.()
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
    const crates = findCrates(root, config.backend.crate)
    if (!crates.some((c) => c.exports.length > 0)) return
    try {
      // A new file each time: a loaded addon can't be replaced in-process.
      addon = await buildAddon(config, crates, join(session, `addon-${generation + 1}.node`), {
        release: false,
        log: (m) => console.log(`  ${m}`),
      })
      rustError = null
    } catch (e) {
      rustError = e instanceof Error ? e.message : String(e)
    }
  }

  const rebuild = async (): Promise<void> => {
    const started = performance.now()
    await rebuildAddon()
    const outDir = join(session, String(++generation))
    try {
      const result = await build(config, {
        dev: true,
        outDir,
        images,
        ...(addon ? { addon } : {}),
      })
      const { createApp } = (await import(join(outDir, 'server', 'app.js'))) as {
        createApp: (manifest: unknown, options: unknown) => Handler
      }
      const { manifest } = (await import(join(outDir, 'server', 'manifest.js'))) as {
        manifest: unknown
      }
      const devOptions = {
        ...config.app,
        builtins: result.builtins,
        dev: true,
        head: result.head + devClient(),
      }
      // The dev client is in `head`, so a CSP asked for in dev lists its hash too.
      devHeaders = await resolveHeaderRules(config, manifest as ClientManifest, devOptions, 'dev')
      const next = createApp(manifest, { ...devOptions, headers: devHeaders })
      // `onStop` of the last build's plugins and hooks, then `onStart` of this one's (RFC 0031 §5): one copy runs.
      await handler?.stop?.()
      handler = next
      await next.start?.(process.env)
      // Jobs (`src/jobs`): this build's runner takes over from the last one's (a memory queue starts empty).
      await jobsRunner?.stop(0)
      await firstPlatform
      jobsRunner = handler.jobs?.start(platform?.platform ?? { env: {} })
      clientDir = result.clientDir
      inputs = result.inputs
      buildError = rustError ?? (await checkPortable(config, process.env, true))
      // Modules are loaded; the previous generation's files are no longer needed.
      rmSync(join(session, String(generation - 1)), { recursive: true, force: true })
      if (buildError) console.error(`\x1b[31m✗\x1b[0m ${buildError}`)
      else console.log(`\x1b[32m✓\x1b[0m built in ${Math.round(performance.now() - started)} ms`)
    } catch (e) {
      buildError = e instanceof Error ? e.message : String(e)
      console.error(`\x1b[31m✗\x1b[0m ${buildError}`)
    }
  }

  await rebuild()

  /** The page morph (the client router's), for in-place updates: built once, on the first request. */
  let morphModule: Promise<string> | undefined
  const buildMorph = async (): Promise<string> => {
    const out = await Bun.build({
      entrypoints: [Bun.resolveSync('#dom/morph', import.meta.dir)],
      target: 'browser',
      format: 'esm',
      throw: false,
    })
    return (await out.outputs[0]?.text()) ?? ''
  }

  // `server.profile` on in `dev` (`true`, or `{ dev: true }`): the dev process's memory, heap snapshots and CPU profiles.
  const profile = profileOf(config.server.profile, 'dev', process.env[PROFILE_TOKEN_ENV])
  const wanted = port ?? config.port
  const listening = listen(
    (p) =>
      Bun.serve<{ fyrqo?: unknown } | undefined>({
        port: p,
        async fetch(request, srv) {
          const url = new URL(request.url)
          // The platform's dev endpoints (Cloudflare: `/_fyrqo/dev/scheduled` runs a cron).
          if (url.pathname.startsWith(DEV_PATH_PREFIX)) {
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
            return srv.upgrade(request, { data: undefined })
              ? undefined
              : new Response('Expected WebSocket', { status: 400 })
          }
          const image = await images.serve(url.pathname).catch((e: unknown) => {
            console.error(`\x1b[31m✗\x1b[0m ${e instanceof Error ? e.message : String(e)}`)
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
          const file =
            (clientDir
              ? await serveStatic(request, { dir: clientDir, ...files }, bunFiles)
              : null) ?? (await serveStatic(request, { dir: config.publicDir, ...files }, bunFiles))
          if (file) return file
          if (buildError) {
            const page = (request.headers.get('accept') ?? '').includes('text/html')
            return page
              ? new Response(
                  `<!doctype html><meta charset="utf-8"><title>Build error</title>${config.app.head ?? ''}<body style="background:#100c0a">${devClient(buildError)}`,
                  { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } },
                )
              : new Response(`Build error: ${buildError}`, { status: 500 })
          }
          if (!handler) return new Response('Starting…', { status: 503 })
          await firstPlatform
          // Channels can upgrade to WebSocket in dev too.
          const response = await handler(request, {
            ...platform?.platform,
            upgradeWebSocket: bunUpgrader(srv),
          })
          return isUpgraded(response) ? undefined : response
        },
        websocket: {
          open(ws) {
            if (ws.data) bunWebSocket.open(ws)
            else ws.subscribe('reload')
          },
          message(ws, message) {
            if (ws.data) bunWebSocket.message(ws, message)
          },
          close(ws) {
            if (ws.data) bunWebSocket.close(ws)
          },
        },
      }),
    wanted,
    { strict, attempts: config.portAttempts },
  )
  const server = listening.server
  if (listening.moved) console.log(movedNote(wanted, listening.port))
  reloadPages = () => server.publish('reload', JSON.stringify({ type: 'reload' }))

  let timer: ReturnType<typeof setTimeout> | undefined
  /** Files changed since the last rebuild (absolute; `null`: the watcher did not say which). */
  const changed = new Set<string | null>()
  const inputWatchers = new Map<string, FSWatcher>()
  const inputNames = new Map<string, Set<string>>()
  const watchInputs = (): void => {
    const wanted = inputWatches(inputs, [config.srcDir, config.publicDir, config.workDir])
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
  watchInputs()
  const schedule = (file: string | null): void => {
    changed.add(file)
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const files = [...changed]
      changed.clear()
      const kind = changeKind(files)
      if (kind === 'reload') {
        config = await loadConfig(root, 'dev', overrides)
        images.close()
        images = new ImagePipeline(config.images, config.publicDir)
        // The adapter (or its options) may have changed.
        restartPlatform()
      }
      await rebuild()
      watchInputs()
      server.publish(
        'reload',
        JSON.stringify(buildError ? { type: 'error', message: buildError } : { type: kind }),
      )
    }, 40)
  }
  for (const dir of [config.srcDir, config.publicDir]) {
    try {
      watch(dir, { recursive: true }, (_event, file) => {
        if (isAppChange(config.workDir, dir, file)) schedule(file ? join(dir, file) : null)
      })
    } catch {
      // Directory missing: nothing to watch.
    }
  }
  // Rust crates (`backend.crate` and workspace members): rebuild the addon on change.
  for (const c of findCrates(root, config.backend.crate)) {
    try {
      watch(c.dir, { recursive: true }, (_event, file) => {
        if (file && /(\.rs|Cargo\.toml)$/.test(file) && !file.startsWith('target')) {
          rustDirty = true
          schedule(join(c.dir, file))
        }
      })
    } catch {
      // Not watchable: changes need a restart.
    }
  }
  watch(root, (_event, file) => {
    if (file && /^fyrqo\.config\.[jt]s$/.test(file)) schedule(join(root, file))
  })

  console.log(`\n  \x1b[38;5;208mfyrqo\x1b[0m dev server ready at \x1b[36m${server.url}\x1b[0m\n`)
}
