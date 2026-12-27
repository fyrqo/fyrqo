import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, relative } from 'node:path'
import { type AdapterContext, writeHeaders } from '#adapters/utils'
import { bundleServer } from '#adapters/utils/bundle'
import { hostRoot, outputFolder } from '#adapters/utils/paths'
import { fileRules, routesReach, sayHeaderLimit } from '#adapters/utils/rules'
import {
  REALTIME_HEARTBEAT,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_TRANSPORTS,
  SRC_DIR,
  STATIC_DOTFILES,
  WORK_DIR,
  WORKER_ENTRY,
} from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import {
  CLOUDFLARE_CHANNELS_BINDING,
  CLOUDFLARE_CHANNELS_CLASS,
  CLOUDFLARE_DEV_PERSIST,
  CLOUDFLARE_DIR,
  CLOUDFLARE_REALTIME,
  CLOUDFLARE_ROUTE_RULE_LENGTH,
  CLOUDFLARE_ROUTE_RULES_MAX,
  CLOUDFLARE_RUN_WORKER_FIRST,
  CLOUDFLARE_TARGET,
} from '#config/defaults-hosts'
import { fileFor, isHidden } from '#config/paths'
import { besideSource } from '#i18n/resolve'
import { localizedPatterns, pageAddresses } from '#i18n/static'
import { builtJobs } from '#jobs'
import { compilePattern } from '#router'
import type { I18nOptions } from '#spec'
import {
  addChannelsObject,
  covers,
  deployRedirect,
  exclusive,
  mergeWranglerConfig,
  ownsFolder,
  readAppConfig,
  rebasePaths,
  redirectDir,
  validRules,
  workerFirstPatterns,
  workerName,
} from './config.ts'
import { type DevPlatformContext, type DevPlatformHandle, startDevPlatform } from './dev.ts'
import { addJobs, workerJobs } from './jobs.ts'
import { writeRustBindings } from './rust-bindings.ts'
import { devVarsFiles, type TypesContext, writeCloudflareTypes } from './types.ts'
import {
  checkWorkerConfig,
  isHandler,
  scanWorker,
  type WorkerExports,
  workerEntry,
} from './worker.ts'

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
   * in the isolate that took the request, as on Pages (rooms then span only that isolate, and
   * clients connect over SSE).
   */
  realtime?: 'durable-object' | 'isolate'
  /**
   * The Worker's own module, relative to `srcDir`: queue, cron, email and tail handlers and Durable Object
   * classes. Default `worker.ts`. Browser code can't import it.
   */
  worker?: string
  /**
   * Rust Workers: the gzip size in bytes over which the build warns. Default 3 MiB, the free plan's limit for a
   * Worker; paid plans allow 10 MiB (`10 * 1024 * 1024`).
   */
  maxGzip?: number
  /** `fyrqo dev`: local bindings through Wrangler's `getPlatformProxy()`. */
  dev?: {
    /** Keep local KV, D1, R2… data in `.wrangler/state` (shared with `wrangler dev`), or in this folder. `false`: in memory. Default `true`. */
    persist?: boolean | string
  }
}

/** What `fyrqo build --runtime rust` adds to the adapter context. */
interface RustContext {
  backend?: { runtime: 'ts' | 'rust' }
  rust?: {
    worker?: (
      out: string,
      options?: {
        user?: { file: string; module: string; classes: string[]; handlers: string[] }
        channels?: boolean
        maxGzip?: number
      },
    ) => Promise<{ bytes: number; classes: string[]; handlers: string[] }>
  }
}

/** The channels the build has (`src/channels/*`). */
async function channelNames(serverEntry: string): Promise<string[]> {
  const mod = (await import(serverEntry)) as { channels?: Record<string, unknown> }
  return Object.keys(mod.channels ?? {})
}

/**
 * The module `src/worker.ts` is bundled from next to a Rust Worker: the app's `data` options for
 * `platformContext`, then the file's own exports.
 */
/** The app's work folder: what the CLI passes, or the default one of a context made by hand. */
const workDir = (ctx: { root: string; workDir?: string }): string =>
  ctx.workDir ?? join(ctx.root, WORK_DIR)

function rustUserModule(workDir: string, outDir: string, file: string): string {
  const runtime = JSON.stringify(Bun.resolveSync('#adapters/cloudflare/runtime', import.meta.dir))
  const optionsFile = join(outDir, 'server', 'options.json')
  const module = join(workDir, 'cloudflare', 'rust-worker.ts')
  mkdirSync(dirname(module), { recursive: true })
  writeFileSync(
    module,
    [
      '// Generated by fyrqo build. Do not edit.',
      `import { configure } from ${runtime}`,
      existsSync(optionsFile)
        ? `import options from ${JSON.stringify(optionsFile)} with { type: 'json' }`
        : 'const options = {}',
      'configure(options)',
      `export * from ${JSON.stringify(file)}`,
      '',
    ].join('\n'),
  )
  return module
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
  const from = JSON.stringify(Bun.resolveSync('#realtime/cloudflare', import.meta.dir))
  return [
    'import { channels, checksChannels } from __SERVER_ENTRY__',
    `import { channelsObject } from ${from}`,
    `/** Channels: one Durable Object per room (RFC 0003 §6). */`,
    `export class ${CLOUDFLARE_CHANNELS_CLASS} extends channelsObject(channels, { ...${JSON.stringify(options)}, check: checksChannels, realtime: options.realtime }) {}`,
  ].join('\n')
}

/** What the built server entry says of the app's addresses. */
interface BuiltApp {
  routes?: { pattern: string; page?: object; endpoint?: object }[]
  channels?: Record<string, unknown>
  options?: { builtins?: { path: string }[]; i18n?: I18nOptions }
  serveOptions?: { static?: { dotfiles?: boolean } }
}

/**
 * Copies the client files. Cloudflare serves whatever is uploaded, so names that begin with a dot stay behind, as the
 * servers do not serve them without `server.static.dotfiles`. `.assetsignore` is for Cloudflare, which keeps it back.
 */
async function copyClient({ clientDir, serverEntry }: AdapterContext, to: string): Promise<void> {
  const { serveOptions }: BuiltApp = await import(serverEntry)
  const all = serveOptions?.static?.dotfiles ?? STATIC_DOTFILES
  cpSync(clientDir, to, {
    recursive: true,
    filter: (from) => {
      const path = `/${relative(clientDir, from).replaceAll('\\', '/')}`
      return all || path === '/' || path === '/.assetsignore' || !isHidden(`${path}/`)
    },
  })
}

/**
 * `_routes.json`'s `exclude`: the URLs Pages serves as files, without running the Function. An exclusion wins
 * over `include`, so a folder is excluded as a whole only when no route of the app (at its address in any language)
 * and no document Fyrqo serves itself can match a URL in it. Files come before prerendered pages: over Cloudflare's
 * limit, a page left out is still rendered by the Function, and a file left out has nothing else to serve it.
 */
async function pagesExclude(ctx: AdapterContext): Promise<string[]> {
  const { routes = [], options: { builtins = [], i18n } = {} }: BuiltApp = await import(
    ctx.serverEntry
  )
  const patterns = [...routes.map((r) => r.pattern), ...builtins.map((document) => document.path)]
  const served = routesReach(localizedPatterns(i18n, patterns))
  const max = CLOUDFLARE_ROUTE_RULES_MAX - 10
  const assetsPrefix = ctx.assetsPrefix ?? ASSETS_PREFIX
  // A page with its files in the other languages beside it: without all of them, the Function renders the page.
  const pages = (ctx.prerendered ?? []).map((page) =>
    i18n && besideSource(i18n) ? pageAddresses(i18n, page) : [page],
  )
  // One rule is the build's own folder.
  const { files, closed } = fileRules(ctx.clientDir, pages.flat(), assetsPrefix, served, max - 1)
  for (const folder of closed)
    ctx.log(
      `cloudflare: warning: ${folder}/ has more files than _routes.json can list one by one (${max} rules), so Pages serves the whole folder as files: no route is reached under ${folder}/. Keep files and routes in folders of their own, or use the Workers target.`,
    )
  const rules = validRules([`${assetsPrefix}*`, ...files]).slice(0, max)
  // The Function renders a page no file can be named after (Pages looks for the decoded address), or no rule can name.
  const named = (address: string): boolean =>
    address.length <= CLOUDFLARE_ROUTE_RULE_LENGTH && !/%[\dA-F]{2}/.test(fileFor(address))
  for (const addresses of pages)
    if (rules.length + addresses.length <= max && addresses.every(named)) rules.push(...addresses)
  return rules
}

/**
 * The static files `globs` take although no route answers their address, as Cloudflare's exceptions (`!/images/*`).
 * The build's own folder goes by the endings of its files: the server answers addresses in it too, none with one.
 */
function filesFirst(
  ctx: AdapterContext,
  patterns: readonly string[],
  globs: readonly string[],
): string[] {
  const prefix = ctx.assetsPrefix ?? ASSETS_PREFIX
  const built = join(ctx.clientDir, prefix)
  const names = existsSync(built) ? readdirSync(built, { recursive: true, encoding: 'utf8' }) : []
  const endings = [...new Set(names.map((name) => extname(name)))].filter(Boolean)
  const routes = patterns.map((pattern) => compilePattern(pattern).regex)
  const { files } = fileRules(ctx.clientDir, ctx.prerendered ?? [], prefix, routesReach(patterns))
  const left = files.filter((file) => !routes.some((route) => route.test(file)))
  return [...endings.map((ending) => `${prefix}*${ending}`), ...left]
    .filter((rule) => globs.some((glob) => covers(glob, rule)))
    .map((rule) => `!${rule}`)
}

/** Resolves `runWorkerFirst` for the generated config; `'routes'` reads the built routes. */
async function runWorkerFirst(
  option: CloudflareAdapterOptions['runWorkerFirst'],
  ctx: AdapterContext,
): Promise<boolean | string[]> {
  if (option !== 'routes') return option ?? CLOUDFLARE_RUN_WORKER_FIRST
  const { routes = [], channels = {}, options }: BuiltApp = await import(ctx.serverEntry)
  const pages = routes.filter((r) => r.page || !r.endpoint).map((r) => r.pattern)
  const patterns = [...routes.map((r) => r.pattern), ...localizedPatterns(options?.i18n, pages)]
  const globs = workerFirstPatterns(patterns, Object.keys(channels).length > 0)
  const max = CLOUDFLARE_ROUTE_RULES_MAX
  const rules = validRules([...globs, ...filesFirst(ctx, patterns, globs)])
  if (rules.length <= max) return rules
  const all = validRules(['/*', ...filesFirst(ctx, patterns, ['/*'])])
  ctx.log(
    `cloudflare: note: the routes need ${rules.length} patterns and Cloudflare takes ${max}, so the Worker runs first for every request but those for static files`,
  )
  if (all.length > max)
    ctx.log(
      `cloudflare: warning: ${all.length - max} static files or folders have no pattern left and are not served: ${all
        .slice(max, max + 3)
        .join(', ')
        .replaceAll('!', '')}… Keep files in folders no route reaches.`,
    )
  return all.slice(0, max)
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
  target: 'workers' | 'pages'
  serverTarget: 'browser'
  runtimes: ['ts', 'rust']
  serverOnly: string[]
  build: (ctx: AdapterContext & RustContext) => Promise<void>
  types: (ctx: TypesContext) => Promise<void>
  devPlatform: (ctx: DevPlatformContext) => Promise<DevPlatformHandle | undefined>
} {
  const env = (): string | undefined => options.env ?? (process.env.CLOUDFLARE_ENV || undefined)
  const workerModule = options.worker ?? WORKER_ENTRY
  const maxGzip = options.maxGzip === undefined ? {} : { maxGzip: options.maxGzip }
  const target = options.target ?? CLOUDFLARE_TARGET
  // A service's own adapter with one of these names its Worker itself.
  const picked = options.config !== undefined || options.env !== undefined
  return {
    name: 'fyrqo/adapters/cloudflare',
    target,
    serverTarget: 'browser',
    runtimes: ['ts', 'rust'],
    serverOnly: [workerModule],
    async build(ctx) {
      // Emptied before it is written: it must be a folder of its own inside outDir.
      const out = outputFolder(
        ctx.outDir,
        options.dir ?? CLOUDFLARE_DIR,
        'fyrqo/adapters/cloudflare',
      )
      const app = readAppConfig(ctx.root, { config: options.config, env: env() })
      const source = app ? relative(ctx.root, app.file) : 'wrangler config'
      const name = workerName(ctx.root, app?.config, ctx.service, picked)
      const wrangler = { ...app?.config, name }
      const rust = ctx.backend?.runtime === 'rust'
      if (rust && !ctx.rust?.worker)
        throw new Error(
          'fyrqo/adapters/cloudflare: the Rust Worker needs `fyrqo build --runtime rust`.',
        )
      // The Worker's own module (`src/worker.ts`): queue, cron, email and tail handlers and Durable Object classes.
      const workerFile = join(ctx.srcDir ?? join(ctx.root, SRC_DIR), workerModule)
      const user = existsSync(workerFile) ? workerFile : undefined
      let exports: WorkerExports = user
        ? scanWorker(readFileSync(user, 'utf8'), relative(ctx.root, user))
        : { classes: [], handlers: [] }
      if (user && target === 'pages')
        throw new Error(
          `fyrqo/adapters/cloudflare: ${relative(ctx.root, user)} needs target 'workers' (Pages Functions run only fetch)`,
        )
      // Channels on Durable Objects (Workers; either runtime).
      const channelsDo =
        target === 'workers' &&
        (options.realtime ?? CLOUDFLARE_REALTIME) === 'durable-object' &&
        (await channelNames(ctx.serverEntry)).length > 0
      if (channelsDo && exports.classes.includes(CLOUDFLARE_CHANNELS_CLASS))
        throw new Error(
          `fyrqo/adapters/cloudflare: ${relative(ctx.root, workerFile)} exports ${CLOUDFLARE_CHANNELS_CLASS}, which is Fyrqo's channels class`,
        )
      // Jobs (`src/jobs`): their crons and queue (Workers; Pages Functions run only fetch).
      const jobs =
        target === 'workers'
          ? await workerJobs(
              ctx.serverEntry,
              wrangler,
              ctx.service ? name : workerName(ctx.root),
              () => {},
            )
          : undefined
      if (
        target === 'pages' &&
        (await builtJobs(ctx.serverEntry).then((j) => Object.keys(j).length))
      )
        ctx.log(
          "  note: Pages Functions run only fetch: jobs run after the request that sends them, and schedules don't tick (target 'workers' runs both)",
        )
      const triggers = jobs && addJobs(wrangler, jobs)
      const known = `the ${target === 'pages' ? 'Pages project' : 'Worker'} ${name}`
      for (const what of [known, ...exclusive(triggers?.config ?? wrangler)])
        ctx.claim?.(
          what,
          'Give each service its own: https://www.fyrqo.com/docs/cloudflare#several-services',
        )
      const workerCrons = triggers && {
        crons: triggers.added,
        others: triggers.others,
        ...(jobs.queue ? { queue: jobs.queue.name } : {}),
      }
      const entry = workerEntry(user, exports, channelsDo ? channelsClass() : '', workerCrons)
      rmSync(out, { recursive: true, force: true })
      const generated = join(out, 'wrangler.json')
      let merged: ReturnType<typeof mergeWranglerConfig>
      if (target === 'pages') {
        await copyClient(ctx, out)
        const exclude = await pagesExclude(ctx)
        if (rust) {
          if (app)
            writeRustBindings(workDir(ctx), app, devVarsFiles(dirname(app.file), app.env), source)
          await ctx.rust?.worker?.(out, maxGzip)
        } else await bundleServer(ctx, entry, out, '_worker.js', 'cloudflare', ['cloudflare:*'])
        writeHeaders(out, ctx)
        sayHeaderLimit(out, (m) => ctx.log(`cloudflare: ${m}`))
        writeFileSync(
          join(out, '.assetsignore'),
          '_worker.js\n_routes.json\n_headers\nfyrqo-*.wasm\nwrangler.json\n',
        )
        writeFileSync(
          join(out, '_routes.json'),
          JSON.stringify({ version: 1, include: ['/*'], exclude }),
        )
        merged = mergeWranglerConfig(wrangler, { target, name }, source)
      } else {
        const assets = join(out, 'assets')
        const worker = join(out, 'worker')
        await copyClient(ctx, assets)
        if (rust) {
          if (app)
            writeRustBindings(workDir(ctx), app, devVarsFiles(dirname(app.file), app.env), source)
          // The Rust build writes `_worker.js/` (the Pages layout); Workers take it as `worker/`.
          const built = await ctx.rust?.worker?.(out, {
            ...(user
              ? {
                  user: {
                    file: relative(ctx.root, user),
                    module: rustUserModule(workDir(ctx), ctx.outDir, user),
                    ...exports,
                  },
                }
              : {}),
            channels: channelsDo,
            ...(workerCrons ? { jobs: workerCrons } : {}),
            ...maxGzip,
          })
          renameSync(join(out, '_worker.js'), worker)
          // The Rust crate's classes and handlers count for the config checks too.
          if (built)
            exports = {
              classes: [...exports.classes, ...built.classes],
              handlers: [...exports.handlers, ...built.handlers.filter(isHandler)],
            }
        } else
          await bundleServer(ctx, entry, worker, 'index.js', 'cloudflare', ['cloudflare:*'], true)
        writeHeaders(assets, ctx)
        sayHeaderLimit(assets, (m) => ctx.log(`cloudflare: ${m}`))
        merged = mergeWranglerConfig(
          wrangler,
          {
            target,
            main: 'worker/index.js',
            assetsDirectory: 'assets',
            runWorkerFirst: await runWorkerFirst(options.runWorkerFirst, ctx),
            name,
            ...(ctx.trailingSlash ? { trailingSlash: ctx.trailingSlash } : {}),
          },
          source,
        )
        if (channelsDo) {
          const added = addChannelsObject(merged.config)
          merged = { config: added.config, notes: [...merged.notes, ...added.notes] }
        }
        checkWorkerConfig(merged.config, exports, source, relative(ctx.root, workerFile))
        if (jobs) {
          const added = addJobs(merged.config, jobs)
          merged = { config: added.config, notes: [...merged.notes, ...added.notes] }
        }
      }
      // Both are read after the build, when it is in its place.
      const final = ctx.finalPath ?? ((path) => path)
      const config = app ? rebasePaths(merged.config, dirname(app.file), final(out)) : merged.config
      mkdirSync(out, { recursive: true })
      writeFileSync(generated, `${JSON.stringify(config, null, 2)}\n`)
      // Wrangler only follows the redirect next to the app's own config file. Services would share it: they are deployed
      // by the config each has, and one left from before would still send the last build it pointed to.
      const from = redirectDir(ctx.root, app)
      const redirect = join(from, '.wrangler', 'deploy', 'config.json')
      const machine = target === 'pages' ? 'CF_PAGES' : 'WORKERS_CI'
      const redirected =
        (app && !options.env && ownsFolder(ctx.root, app, ctx.service)) ||
        hostRoot(ctx, machine, relative(ctx.root, redirect)) === ctx.root
      if (redirected) {
        mkdirSync(dirname(redirect), { recursive: true })
        writeFileSync(redirect, deployRedirect(from, final(generated)))
      } else rmSync(redirect, { force: true })

      const shown = relative(ctx.root, out) || out
      ctx.log(
        `cloudflare: ${shown} (${target === 'pages' ? 'Pages' : 'Workers with static assets'}${app ? `, from ${source}${app.env ? ` env.${app.env}` : ''}` : ''})`,
      )
      for (const note of [...(app?.notes ?? []), ...merged.notes]) ctx.log(`  note: ${note}`)
      const deploy = target === 'pages' ? 'wrangler pages deploy' : 'wrangler deploy'
      const file = relative(ctx.root, generated)
      ctx.log(
        redirected
          ? `  deploy: ${deploy} (from ${from === ctx.root ? 'the project root' : relative(ctx.root, from)}; it reads ${file})`
          : // Pages takes no path to a config, only a folder to run in.
            `  deploy: ${deploy} ${target === 'pages' ? `--cwd ${shown}` : `-c ${file}`} (${known})`,
      )
      if (!app)
        ctx.log('  bindings: add a wrangler.jsonc (KV, D1, R2, vars…); Fyrqo fills in the rest')
    },
    async types(ctx) {
      await writeCloudflareTypes(ctx, { config: options.config, env: env(), worker: workerModule })
      // The Rust side of the same bindings: bindings.rs and bindings.json.
      const app = readAppConfig(ctx.root, { config: options.config, env: env() })
      if (app)
        writeRustBindings(
          workDir(ctx),
          app,
          devVarsFiles(dirname(app.file), app.env),
          relative(ctx.root, app.file),
        )
    },
    devPlatform: (ctx) =>
      startDevPlatform(ctx, {
        picked,
        config: options.config,
        env: env(),
        worker: workerModule,
        persist: options.dev?.persist ?? CLOUDFLARE_DEV_PERSIST,
      }),
  }
}
