import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ownBun } from '#adapters/utils/own-bun'
import { staticFolder } from '#adapters/utils/paths'
import { PREVIEW_HOST } from '#config/defaults'
import { pageAt } from '#i18n/resolve'
import { compressor, createServer, type Files, nodeFiles, type ServeOptions } from '#serve'
import { serveBun, withBunFile } from '#serve/bun'
import type { AppOptions } from '#spec'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import { bindingsFor, requiredServerEnv } from './env.ts'
import { runCloudflareModules } from './host-modules.ts'
import { foreignSystem, isStatic } from './languages/hosts.ts'
import { thisSystem } from './languages/systems.ts'
import {
  candidate,
  type ListenOptions,
  listen,
  listenAsync,
  movedNote,
  portAttempts,
} from './listen.ts'
import { hasFront } from './run-build.ts'
import { runApps } from './services.ts'
import { onEachSignal } from './signals.ts'

/**
 * What the static preview compresses with: a static host (Cloudflare, Netlify, Vercel…) always compresses, so the
 * preview does too when `server.compression` is not set (it is the setting of `fyrqo serve`, off by default, which a
 * static app does not run; without this a local Lighthouse run measured every file uncompressed). A value the app
 * sets is kept: `false` previews uncompressed, settings are used as given.
 */
export function hostCompression(
  set: ServeOptions['compression'],
): NonNullable<ServeOptions['compression']> {
  return set ?? true
}

/** `file` of the build's `server/` folder, if the build wrote one. */
function builtJson(config: ResolvedConfig, file: string): unknown {
  const path = join(config.outDir, 'server', file)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
}

/** The local listener uses the same asset rules and security headers as the production build. */
function previewOptions(config: ResolvedConfig, host: string) {
  // Preview listens on localhost at its own port, with no load balancer in front: not `listen`'s addresses, and
  // no PROXY headers to read.
  const { listen: _listen, proxyProtocol: _proxied, ...served } = config.server
  const base: ServeOptions = {
    ...(served as ServeOptions),
    host,
    env: bindingsFor(config.env, process.env),
    // One process: preview moves to the next port when one is taken, which a supervisor of several can't see.
    // The Rust preview runs `server.workers` threads, as production does.
    workers: 1,
    shutdown: { ...config.server.shutdown, signals: false },
    // As in production: the server does not start without its required variables.
    requiredEnv: requiredServerEnv(config.env),
    // The `compression()` plugin's code, which a production server entry carries when compression is on.
    compress: compressor,
  }
  // The header rules the build resolved (`security`, with the CSP hashes, and `headers`), as production has them.
  const built = (builtJson(config, 'serve.json') as ServeOptions | undefined)?.static
  // Static files as production serves them: the build's files are cached for good wherever `assetsPrefix` puts them.
  const files = {
    ...config.server.static,
    ...(config.app.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
    immutablePrefix: config.server.static?.immutablePrefix ?? config.assetsPrefix,
    ...(built?.headers ? { headers: built.headers } : {}),
    ...(built?.endpoints ? { endpoints: built.endpoints } : {}),
  }
  return { base, files }
}

/**
 * What `make` gives, made again once a build has written `file` anew. A build that runs beside the preview changes the
 * files and the hashes of the policy that lets their scripts run: with the old headers the browser refuses the new ones.
 */
export function madeOfBuild<T>(file: string, make: () => T): () => T {
  const time = () => statSync(file, { throwIfNoEntry: false })?.mtimeMs
  let [of, made] = [time(), make()]
  return () => {
    const now = time()
    // No file: the build is at it.
    if (now === undefined || now === of) return made
    try {
      made = make()
      of = now
    } catch {
      // Half written: the next request looks again.
    }
    return made
  }
}

/** The file of a page in a static export: `about.html`, or its folder's index with `trailingSlash: 'always'`. */
const exported = (path: string): string =>
  existsSync(path) ? path : path.replace(/\.html$/, '/index.html')

/** The 404 page of the nearest folder, as Cloudflare Pages takes it: an app that is in the build of another has its own. */
export function nearestNotFound(dir: string, path: string): string {
  const folders = path.split('/').filter((part) => part && !/^\.+$|[\\\0]|%/.test(part))
  for (; folders.length; folders.pop()) {
    const file = join(dir, ...folders, '404.html')
    if (existsSync(file)) return file
  }
  return join(dir, '404.html')
}

const exportedFiles: Files = {
  // The folder has no `about.html` where `stat` finds one: ask it each time.
  has: () => true,
  stat: (path) => nodeFiles.stat(exported(path)),
  open: (path) => nodeFiles.open(exported(path)),
}

/** Serves the production build locally, with the same server and options as production. */
export async function preview(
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
  const host = selection?.host ?? PREVIEW_HOST
  const config = selection?.config ?? (await loadConfig(root, 'preview', overrides, service))
  // Use the preview host for every service, including static builds. Production start binds fixed ports.
  const names = selection?.names.length ? selection.names : Object.keys(config.services)
  if (!service && names.length) {
    await runApps(names, selection?.parallel ?? 1, async (name, i) => {
      const next =
        port === undefined
          ? (config.services[name]?.port ?? candidate(config.port, i + 1))
          : candidate(port, i)
      await preview(root, next, strict, overrides, name, { host, names: [], parallel: 1 })
    })
    return
  }
  const system = foreignSystem(config)
  if (system)
    throw new Error(
      `[fyrqo] This build is for ${system}, and this machine is ${thisSystem() ?? 'another one'}: it can't be started here. \`fyrqo build\` without \`--system\` makes one that can.`,
    )
  const preferred = port ?? config.service?.port
  const wanted = preferred === undefined ? candidate(config.port, 1) : candidate(preferred, 0)
  const label = service ? `fyrqo preview ${service}` : 'fyrqo preview'
  const policy = { strict, attempts: config.portAttempts }
  if (config.adapter && isStatic(config)) {
    const staticDir = staticFolder(config.outDir, config.adapter)
    if (!existsSync(staticDir))
      throw new Error(`No static build at ${staticDir}. Run fyrqo build first.`)
    // Like a static host: files first, then 404.html. Compressed like a CDN would, so local
    // Lighthouse runs match production.
    const missing = (request: Request): Response =>
      new Response(Bun.file(nearestNotFound(staticDir, new URL(request.url).pathname)), {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    // The rules name a page by its route path, so a translated one is asked by that, as the written `_headers` do.
    const i18n = (builtJson(config, 'options.json') as AppOptions | undefined)?.i18n
    if (i18n) missing.page = (_: Request, address: string) => ({ path: pageAt(i18n, address).path })
    const site = madeOfBuild(join(config.outDir, 'server', 'serve.json'), () => {
      const { base, files } = previewOptions(config, host)
      return createServer(
        missing,
        {
          ...base,
          compression: hostCompression(base.compression),
          static: { ...files, dir: staticDir },
        },
        { files: exportedFiles, host: 'bun' },
      )
    })
    const {
      server,
      port: got,
      moved,
    } = listen(
      (p) =>
        Bun.serve({
          port: p,
          hostname: host,
          fetch: async (r) => withBunFile(await site().fetch(r)),
        }),
      wanted,
      policy,
    )
    if (moved) console.log(movedNote(wanted, got))
    console.log(`\n  ${label} (static) at ${server.url}\n`)
    return
  }
  if (config.backend.runtime === 'rust')
    return previewRust(config, wanted, portAttempts(wanted, policy), host)
  if (config.backend.runtime === 'duoryn') return previewDuoryn(config, wanted, policy, host)
  const entry = join(config.outDir, 'server', 'entry.js')
  if (!existsSync(entry)) throw new Error('No build found. Run `fyrqo build` first.')
  runCloudflareModules(config)
  const { base, files } = previewOptions(config, host)
  const { handler } = (await import(entry)) as {
    handler: (r: Request, p?: unknown) => Promise<Response>
  }
  const {
    server,
    port: got,
    moved,
  } = await listenAsync(
    (p) =>
      serveBun(
        handler,
        {
          ...base,
          port: p,
          static: { ...files, dir: join(config.outDir, 'client') },
        },
        ['--host', host, '--port', String(p)],
      ),
    wanted,
    policy,
  )
  if (moved) console.log(movedNote(wanted, got))
  console.log(`\n  ${label} at ${server.url}\n`)
}

function previewRust(config: ResolvedConfig, wanted: number, attempts: number, host: string): void {
  const binary = join(
    config.outDir,
    'server',
    process.platform === 'win32' ? `${config.rust.binary}.exe` : config.rust.binary,
  )
  // The real build output: the native binary, on the same options as production.
  if (!existsSync(binary))
    throw new Error('No Rust build found. Run `fyrqo build --runtime rust` first.')
  previewProgram([binary], config, wanted, host, {
    ...ownBun(),
    FYRQO_DIST: config.outDir,
    FYRQO_PREVIEW_PORT_ATTEMPTS: String(attempts),
  })
}

/** The entry of the build, or its Rust server, starts the program, on the first port that is free. */
async function previewDuoryn(
  config: ResolvedConfig,
  wanted: number,
  policy: ListenOptions,
  host: string,
): Promise<void> {
  const entry = join(config.outDir, 'index.js')
  const front = hasFront(config.outDir)
  if (!front && !existsSync(entry))
    throw new Error('No server in Duoryn found. Run `fyrqo build --runtime duoryn` first.')
  const free = listen(
    (port) => Bun.listen({ port, hostname: host, socket: { data() {} } }),
    wanted,
    policy,
  )
  free.server.stop(true)
  if (free.moved) console.log(movedNote(wanted, free.port))
  if (front) previewRust(config, free.port, 1, host)
  else previewProgram([process.execPath, entry], config, free.port, host, {})
}

/** Runs a server that is a program of its own until this process ends. */
function previewProgram(
  command: readonly string[],
  config: ResolvedConfig,
  port: number,
  host: string,
  env: Record<string, string>,
): void {
  const proc = Bun.spawn(
    [
      ...command,
      '--port',
      String(port),
      '--host',
      host,
      ...(config.resources?.usage ? ['--usage', config.resources.usage] : []),
      ...(config.resources?.workers ? ['--workers', String(config.resources.workers)] : []),
    ],
    {
      env: {
        ...process.env,
        ...bindingsFor(config.env, process.env),
        ...env,
      },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )
  const remove = onEachSignal((signal) => proc.kill(signal))
  // The binary reports the URL only after binding, including TLS and the actual port.
  const stop = () => proc.kill()
  process.once('exit', stop)
  void proc.exited.then((code) => {
    remove()
    process.off('exit', stop)
    if (code) process.exitCode = code
  })
}
