import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AdapterContext, bundle, staticPathRules, writeHeaders } from '@fyrqo/adapter-utils'
import {
  CLOUDFLARE_DEV_PERSIST,
  CLOUDFLARE_DIR,
  CLOUDFLARE_ROUTE_RULES_MAX,
  CLOUDFLARE_RUN_WORKER_FIRST,
  CLOUDFLARE_TARGET,
  SRC_DIR,
  WORKER_ENTRY,
} from '@fyrqo/config/defaults'
import {
  deployRedirect,
  mergeWranglerConfig,
  readAppConfig,
  rebasePaths,
  redirectDir,
  workerFirstPatterns,
  workerName,
} from './config.ts'
import { type DevPlatformContext, type DevPlatformHandle, startDevPlatform } from './dev.ts'
import { type TypesContext, writeCloudflareTypes } from './types.ts'
import { checkWorkerConfig, scanWorker, type WorkerExports, workerEntry } from './worker.ts'

export type { DevPlatformContext, DevPlatformHandle } from './dev.ts'
export type { TypesContext } from './types.ts'

export interface CloudflareAdapterOptions {
  /** `workers` (Workers with static assets, the default) or `pages` (Pages, advanced mode `_worker.js`). */
  target?: 'workers' | 'pages'
  /** Output directory relative to `outDir`. Default `cloudflare`. */
  dir?: string
  /** The app's Wrangler config, relative to the root. Default: `wrangler.json`, `wrangler.jsonc` or `wrangler.toml`. */
  config?: string
  /** Wrangler environment (`env.<name>`) to build for. Default: `$CLOUDFLARE_ENV` (`fyrqo build --cf-env <name>`), else the top level. */
  env?: string
  /**
   * Workers: which requests run the Worker before static files are looked up. `false` (default):
   * files first, as on every other Fyrqo host. `'routes'`: every route pattern (and channels), so
   * a route always wins over a same-named file and hooks see every route request. `true`: all.
   * A list: Cloudflare's own patterns. The app's `assets.run_worker_first` wins over this.
   */
  runWorkerFirst?: boolean | 'routes' | string[]
  /** `fyrqo dev`: local bindings through Wrangler's `getPlatformProxy()`. */
  dev?: {
    /** Keep local KV, D1, R2… data in `.wrangler/state` (shared with `wrangler dev`), or in this folder. `false`: in memory. Default `true`. */
    persist?: boolean | string
  }
}

/** What `fyrqo build --runtime rust` adds to the adapter context. */
interface RustContext {
  backend?: { runtime: 'ts' | 'rust' }
  rust?: { worker?: (out: string) => Promise<{ bytes: number }> }
}

/** Resolves `runWorkerFirst` for the generated config; `'routes'` reads the built routes. */
async function runWorkerFirst(
  option: CloudflareAdapterOptions['runWorkerFirst'],
  serverEntry: string,
  log: (message: string) => void,
): Promise<boolean | string[]> {
  if (option !== 'routes') return option ?? CLOUDFLARE_RUN_WORKER_FIRST
  const mod = (await import(serverEntry)) as {
    routes?: { pattern: string }[]
    channels?: Record<string, unknown>
  }
  const patterns = workerFirstPatterns(
    (mod.routes ?? []).map((r) => r.pattern),
    Object.keys(mod.channels ?? {}).length > 0,
  )
  if (patterns.length <= CLOUDFLARE_ROUTE_RULES_MAX) return patterns
  log(
    `cloudflare: warning: ${patterns.length} route patterns are over Cloudflare's ${CLOUDFLARE_ROUTE_RULES_MAX}; the Worker runs first for every request instead`,
  )
  return true
}

/**
 * Cloudflare Workers with static assets (default) or Pages, from the app's own `wrangler.jsonc`.
 *
 * Workers: `dist/cloudflare/{wrangler.json, worker/, assets/}` plus `.wrangler/deploy/config.json`,
 * so `wrangler deploy` (and `wrangler dev`) from the project root use the build. Pages: one
 * directory with `_worker.js` and the static files, deployed with `wrangler pages deploy`.
 * Bindings reach loaders as `ctx.platform.env`, typed by `fyrqo sync`.
 */
export function cloudflareAdapter(options: CloudflareAdapterOptions = {}): {
  name: string
  serverTarget: 'browser'
  runtimes: ['ts', 'rust']
  build: (ctx: AdapterContext & RustContext) => Promise<void>
  types: (ctx: TypesContext) => Promise<void>
  devPlatform: (ctx: DevPlatformContext) => Promise<DevPlatformHandle | undefined>
} {
  const env = (): string | undefined => options.env ?? (process.env.CLOUDFLARE_ENV || undefined)
  return {
    name: '@fyrqo/adapter-cloudflare',
    serverTarget: 'browser',
    runtimes: ['ts', 'rust'],
    async build(ctx) {
      const target = options.target ?? CLOUDFLARE_TARGET
      const out = join(ctx.outDir, options.dir ?? CLOUDFLARE_DIR)
      const app = readAppConfig(ctx.root, { config: options.config, env: env() })
      const source = app ? relative(ctx.root, app.file) : 'wrangler config'
      const rust = ctx.backend?.runtime === 'rust'
      if (rust && !ctx.rust?.worker)
        throw new Error(
          '@fyrqo/adapter-cloudflare: the Rust Worker needs `fyrqo build --runtime rust`.',
        )
      // src/worker.ts: queue, cron, email and tail handlers and Durable Object classes.
      const workerFile = join(ctx.srcDir ?? join(ctx.root, SRC_DIR), WORKER_ENTRY)
      const user = existsSync(workerFile) ? workerFile : undefined
      const exports: WorkerExports = user
        ? scanWorker(readFileSync(user, 'utf8'), relative(ctx.root, user))
        : { classes: [], handlers: [] }
      if (user && target === 'pages')
        throw new Error(
          `@fyrqo/adapter-cloudflare: ${relative(ctx.root, user)} needs target 'workers' (Pages Functions run only fetch)`,
        )
      if (user && rust)
        throw new Error(
          `@fyrqo/adapter-cloudflare: ${relative(ctx.root, user)} is not bundled with the Rust Worker yet`,
        )
      const entry = workerEntry(user, exports)
      rmSync(out, { recursive: true, force: true })
      const generated = join(out, 'wrangler.json')
      let merged: ReturnType<typeof mergeWranglerConfig>
      if (target === 'pages') {
        cpSync(ctx.clientDir, out, { recursive: true })
        const exclude = staticPathRules(
          ctx.clientDir,
          CLOUDFLARE_ROUTE_RULES_MAX - 10,
          ctx.prerendered,
          ctx.immutable?.prefix,
        )
        if (rust) await ctx.rust?.worker?.(out)
        else await bundle(ctx, entry, out, '_worker.js', 'browser', ['cloudflare:*'])
        writeHeaders(out, ctx)
        writeFileSync(
          join(out, '.assetsignore'),
          '_worker.js\n_routes.json\n_headers\nfyrqo-addon.wasm\nwrangler.json\n',
        )
        writeFileSync(
          join(out, '_routes.json'),
          JSON.stringify({ version: 1, include: ['/*'], exclude }),
        )
        merged = mergeWranglerConfig(
          app?.config ?? {},
          { target, name: workerName(ctx.root) },
          source,
        )
      } else {
        const assets = join(out, 'assets')
        const worker = join(out, 'worker')
        cpSync(ctx.clientDir, assets, { recursive: true })
        if (rust) {
          // The Rust build writes `_worker.js/` (the Pages layout); Workers take it as `worker/`.
          await ctx.rust?.worker?.(out)
          renameSync(join(out, '_worker.js'), worker)
        } else await bundle(ctx, entry, worker, 'index.js', 'browser', ['cloudflare:*'])
        writeHeaders(assets, ctx)
        merged = mergeWranglerConfig(
          app?.config ?? {},
          {
            target,
            main: 'worker/index.js',
            assetsDirectory: 'assets',
            runWorkerFirst: await runWorkerFirst(options.runWorkerFirst, ctx.serverEntry, ctx.log),
            name: workerName(ctx.root),
          },
          source,
        )
        checkWorkerConfig(merged.config, exports, source)
      }
      const config = app ? rebasePaths(merged.config, dirname(app.file), out) : merged.config
      mkdirSync(out, { recursive: true })
      writeFileSync(generated, `${JSON.stringify(config, null, 2)}\n`)
      // Wrangler only follows the redirect next to the app's own config file.
      const from = redirectDir(ctx.root, app)
      mkdirSync(join(from, '.wrangler', 'deploy'), { recursive: true })
      writeFileSync(
        join(from, '.wrangler', 'deploy', 'config.json'),
        deployRedirect(from, generated),
      )

      const shown = relative(ctx.root, out) || out
      ctx.log(
        `cloudflare: ${shown} (${target === 'pages' ? 'Pages' : 'Workers with static assets'}${app ? `, from ${source}${app.env ? ` env.${app.env}` : ''}` : ''})`,
      )
      for (const note of [...(app?.notes ?? []), ...merged.notes]) ctx.log(`  note: ${note}`)
      ctx.log(
        `  deploy: ${target === 'pages' ? 'wrangler pages deploy' : 'wrangler deploy'} (from ${from === ctx.root ? 'the project root' : relative(ctx.root, from)}; it reads ${relative(ctx.root, generated)})`,
      )
      if (!app)
        ctx.log('  bindings: add a wrangler.jsonc (KV, D1, R2, vars…); Fyrqo fills in the rest')
    },
    types: (ctx) => writeCloudflareTypes(ctx, { config: options.config, env: env() }),
    devPlatform: (ctx) =>
      startDevPlatform(ctx, {
        config: options.config,
        env: env(),
        persist: options.dev?.persist ?? CLOUDFLARE_DEV_PERSIST,
      }),
  }
}
