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
  CLOUDFLARE_CHANNELS_BINDING,
  CLOUDFLARE_CHANNELS_CLASS,
  CLOUDFLARE_DEV_PERSIST,
  CLOUDFLARE_DIR,
  CLOUDFLARE_REALTIME,
  CLOUDFLARE_ROUTE_RULES_MAX,
  CLOUDFLARE_RUN_WORKER_FIRST,
  CLOUDFLARE_TARGET,
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
  SRC_DIR,
  WORKER_ENTRY,
} from '@fyrqo/config/defaults'
import {
  addChannelsObject,
  deployRedirect,
  mergeWranglerConfig,
  readAppConfig,
  rebasePaths,
  redirectDir,
  workerFirstPatterns,
  workerName,
} from './config.ts'
import { type DevPlatformContext, type DevPlatformHandle, startDevPlatform } from './dev.ts'
import { writeRustBindings } from './rust-bindings.ts'
import { devVarsFiles, type TypesContext, writeCloudflareTypes } from './types.ts'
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
  /**
   * Channels (`src/channels/*`) on Workers. `'durable-object'` (default): one Durable Object per
   * room, `FyrqoChannels` on the `FYRQO_CHANNELS` binding, with WebSocket hibernation. `'isolate'`:
   * in the isolate that took the request, as on Pages (rooms then span only that isolate).
   */
  realtime?: 'durable-object' | 'isolate'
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

/** The channels the build has (`src/channels/*`). */
async function channelNames(serverEntry: string): Promise<string[]> {
  const mod = (await import(serverEntry)) as { channels?: Record<string, unknown> }
  return Object.keys(mod.channels ?? {})
}

/** The worker entry's lines for the channels Durable Object class. */
function channelsClass(): string {
  const options = {
    binding: CLOUDFLARE_CHANNELS_BINDING,
    defaults: {
      heartbeat: REALTIME_HEARTBEAT,
      maxMessageBytes: REALTIME_MAX_MESSAGE_BYTES,
      transports: REALTIME_TRANSPORTS,
    },
  }
  const from = JSON.stringify(Bun.resolveSync('@fyrqo/realtime/cloudflare', import.meta.dir))
  return [
    'import { channels } from __SERVER_ENTRY__',
    `import { channelsObject } from ${from}`,
    `/** Channels: one Durable Object per room (RFC 0003 §6). */`,
    `export class ${CLOUDFLARE_CHANNELS_CLASS} extends channelsObject(channels, { ...${JSON.stringify(options)}, realtime: options.realtime }) {}`,
  ].join('\n')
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
      // Channels on Durable Objects: Workers with the TS runtime (Rust: RFC 0003 step 11).
      const channelsDo =
        target === 'workers' &&
        !rust &&
        (options.realtime ?? CLOUDFLARE_REALTIME) === 'durable-object' &&
        (await channelNames(ctx.serverEntry)).length > 0
      if (channelsDo && exports.classes.includes(CLOUDFLARE_CHANNELS_CLASS))
        throw new Error(
          `@fyrqo/adapter-cloudflare: src/worker.ts exports ${CLOUDFLARE_CHANNELS_CLASS}, which is Fyrqo's channels class`,
        )
      const entry = workerEntry(user, exports, channelsDo ? channelsClass() : '')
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
        if (rust) {
          if (app)
            writeRustBindings(ctx.root, app, devVarsFiles(dirname(app.file), app.env), source)
          await ctx.rust?.worker?.(out)
        } else await bundle(ctx, entry, out, '_worker.js', 'browser', ['cloudflare:*'])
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
          if (app)
            writeRustBindings(ctx.root, app, devVarsFiles(dirname(app.file), app.env), source)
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
        if (channelsDo) {
          const added = addChannelsObject(merged.config)
          merged = { config: added.config, notes: [...merged.notes, ...added.notes] }
        }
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
    async types(ctx) {
      await writeCloudflareTypes(ctx, { config: options.config, env: env() })
      // The Rust side of the same bindings: bindings.rs and bindings.json.
      const app = readAppConfig(ctx.root, { config: options.config, env: env() })
      if (app)
        writeRustBindings(
          ctx.root,
          app,
          devVarsFiles(dirname(app.file), app.env),
          relative(ctx.root, app.file),
        )
    },
    devPlatform: (ctx) =>
      startDevPlatform(ctx, {
        config: options.config,
        env: env(),
        persist: options.dev?.persist ?? CLOUDFLARE_DEV_PERSIST,
      }),
  }
}
