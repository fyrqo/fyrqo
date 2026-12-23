/**
 * `fyrqo dev` on Cloudflare (RFC 0003 §3): real local bindings (KV, D1, R2, queues, vars,
 * secrets…) from the app's Wrangler config through Wrangler's `getPlatformProxy()`, the same
 * simulators `wrangler dev` uses, with data kept in `.wrangler/state`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { SRC_DIR, WORK_DIR, WORKER_ENTRY } from '#config/defaults'
import { CLOUDFLARE_CONFIG_FILES } from '#config/defaults-hosts'
import { installCommand, installDocs } from '#config/packages'
import { workerName as deployedName, findConfigFile, readAppConfig, rebasePaths } from './config.ts'
import {
  DEV_SCHEDULED_PATH,
  needsNode,
  type PlatformWorker,
  proxyConfig,
  startPlatformWorker,
} from './dev-worker.ts'
import { devVarsFiles } from './types.ts'
import { scanWorker } from './worker.ts'
import { findPackage, loadWrangler } from './wrangler.ts'

/** What the dev server hands the adapter. */
export interface DevPlatformContext {
  root: string
  /** The app's sources, where `src/worker.ts` lives. Default `<root>/src`. */
  srcDir?: string
  /** The app's `data` options, for `platformContext` in `src/worker.ts`. */
  data?: unknown
  /** Fyrqo's work folder (`workDir` in the config), absolute. Default `<root>/.fyrqo`. */
  workDir?: string
  /** A folder of this dev session for generated files. Default `dev/cloudflare` in the work folder. */
  sessionDir?: string
  /** With `services`: the one this dev server runs. */
  service?: { name: string; ownAdapter: boolean }
  log: (message: string) => void
}

/** A running dev platform. The dev server keeps one across rebuilds. */
export interface DevPlatformHandle {
  /** Merged into every request's `platform` (`env`, `ctx`, `cf`). */
  platform: Record<string, unknown>
  /** Files whose change replaces it with a fresh one. */
  files: string[]
  /** Stops it, after the `waitUntil` work it was handed. */
  dispose: () => Promise<void>
  /** Dev-only endpoints the dev server answers first (`/_fyrqo/dev/scheduled`). */
  routes?: Record<string, (request: Request) => Promise<Response>>
}

/**
 * `ctx` for dev requests. The proxy's own `waitUntil` does nothing, which would drop ISR's
 * background renders: this one keeps each promise until `settle()` and logs a rejection.
 */
export function devExecutionContext(): {
  ctx: { waitUntil: (p: Promise<unknown>) => void; passThroughOnException: () => void }
  settle: () => Promise<void>
} {
  const pending = new Set<Promise<unknown>>()
  return {
    ctx: {
      waitUntil(promise) {
        const p = Promise.resolve(promise).catch((e: unknown) =>
          console.error('[fyrqo] waitUntil:', e),
        )
        pending.add(p)
        void p.finally(() => pending.delete(p))
      },
      passThroughOnException() {},
    },
    settle: async () => {
      await Promise.allSettled([...pending])
    },
  }
}

let warned = false
let warnedNode = false
/** The platform Worker per app or service: a restart stops the old one first, as both take the same name. */
const running = new Map<string, PlatformWorker>()

/** Starts local bindings for the app's Wrangler config (none without a config or wrangler). */
export async function startDevPlatform(
  ctx: DevPlatformContext,
  options: {
    config?: string | undefined
    env?: string | undefined
    /** The adapter's own options pick the config or the environment (see `workerName`). */
    picked?: boolean
    /** The Worker's own module, relative to `srcDir` (the adapter's `worker` option). */
    worker?: string | undefined
    persist: boolean | string
  },
): Promise<DevPlatformHandle | undefined> {
  const file = findConfigFile(ctx.root, options.config)
  const none = (files: string[]): DevPlatformHandle => ({
    platform: {},
    files,
    dispose: async () => {},
  })
  const workerFile = join(ctx.srcDir ?? join(ctx.root, SRC_DIR), options.worker ?? WORKER_ENTRY)
  const workerName = relative(ctx.root, workerFile)
  // No config yet: watch for one to appear.
  if (!file) return none([...CLOUDFLARE_CONFIG_FILES.map((f) => join(ctx.root, f)), workerFile])
  // Validates the file and the environment with Fyrqo's messages before Wrangler reads it.
  const app = readAppConfig(ctx.root, { config: options.config, env: options.env })
  if (!app) return none([file, workerFile])
  const name = deployedName(ctx.root, app.config, ctx.service, options.picked)
  const wrangler = await loadWrangler(ctx.root)
  if (!wrangler) {
    if (!warned)
      ctx.log(
        `cloudflare: wrangler is not installed, so dev has no bindings (platform.env): \`${installCommand('cloudflare')}\` (${installDocs('cloudflare')})`,
      )
    warned = true
    return none([file, workerFile])
  }
  const started = performance.now()
  const configDir = dirname(file)
  const workDir =
    ctx.sessionDir ?? join(ctx.workDir ?? join(ctx.root, WORK_DIR), 'dev', 'cloudflare')
  // Wrangler's own location (`.wrangler/state`, as `wrangler d1 migrations apply --local` uses),
  // or the app's folder; with `false`, a folder of this session, so the platform Worker shares it.
  const persistTo =
    options.persist === true
      ? join(configDir, '.wrangler', 'state')
      : options.persist === false
        ? join(workDir, 'state')
        : resolve(configDir, options.persist)

  // src/worker.ts with classes or handlers: its own Worker in `wrangler dev` (under Node).
  const exports = existsSync(workerFile)
    ? scanWorker(readFileSync(workerFile, 'utf8'), workerName)
    : undefined
  let worker: PlatformWorker | undefined
  const key = JSON.stringify([ctx.root, ctx.service?.name])
  const previous = running.get(key)
  if (previous) {
    running.delete(key)
    await previous.stop()
  }
  if (exports && (exports.classes.length > 0 || exports.handlers.length > 0)) {
    const node = Bun.which('node')
    const cli = findPackage('wrangler', ctx.root)
    if (!node) {
      if (!warnedNode) ctx.log(needsNode(workerName))
      warnedNode = true
    } else if (cli) {
      worker = await startPlatformWorker({
        root: ctx.root,
        app: { ...app, config: { ...app.config, name } },
        userWorker: workerFile,
        exports,
        data: ctx.data,
        dir: join(workDir, 'worker'),
        node,
        wrangler: join(cli.dir, 'bin', 'wrangler.js'),
        persistTo,
        envFiles: devVarsFiles(configDir, app.env),
        log: ctx.log,
      })
      running.set(key, worker)
    }
  }

  let configPath = file
  if (worker && exports) {
    // The proxy's copy: the app's Durable Objects and Workflows live in the platform Worker.
    configPath = join(workDir, 'proxy.json')
    mkdirSync(workDir, { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify(
        rebasePaths(proxyConfig(app.config, exports, worker.name), configDir, workDir),
        null,
        2,
      ),
    )
  }
  const secrets = devVarsFiles(configDir, app.env)
  const proxy = await wrangler.getPlatformProxy({
    configPath,
    // The app's own file reads `.dev.vars` and `--cf-env` itself; the copy is already flattened.
    ...(configPath === file
      ? options.env
        ? { environment: options.env }
        : {}
      : secrets.length > 0
        ? { envFiles: secrets }
        : {}),
    persist: { path: join(persistTo, 'v3') },
  })
  const exec = devExecutionContext()
  const names = Object.keys(proxy.env)
  ctx.log(
    `cloudflare: ${names.length} binding${names.length === 1 ? '' : 's'} (${names.join(', ') || 'none'}) in ${Math.round(performance.now() - started)} ms`,
  )
  if (worker && exports)
    ctx.log(
      `cloudflare: ${relative(ctx.root, workerFile)} runs in wrangler dev (${[...exports.classes, ...exports.handlers].join(', ')})`,
    )
  const scheduled = worker && exports?.handlers.includes('scheduled') ? worker : undefined
  return {
    platform: { env: proxy.env, cf: proxy.cf, ctx: exec.ctx },
    files: [file, workerFile],
    routes: {
      // Runs `scheduled` from src/worker.ts, as a cron would: `?cron=0 3 * * *`.
      [DEV_SCHEDULED_PATH]: async (request) => {
        if (!scheduled)
          return new Response(
            `${workerName} has no \`scheduled\` export (or dev could not run it)`,
            {
              status: 404,
            },
          )
        const cron = new URL(request.url).searchParams.get('cron') ?? '* * * * *'
        const r = await fetch(`${scheduled.url}/__scheduled?cron=${encodeURIComponent(cron)}`)
        return new Response(await r.text(), { status: r.status })
      },
    },
    dispose: async () => {
      await exec.settle()
      await proxy.dispose()
      if (worker && running.get(key) === worker) {
        running.delete(key)
        await worker.stop()
      }
    },
  }
}
