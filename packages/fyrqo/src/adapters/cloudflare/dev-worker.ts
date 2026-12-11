/**
 * `src/worker.ts` in dev (RFC 0003 §3, step 7). `getPlatformProxy()` gives bindings but runs no
 * Worker code, so Durable Objects, queue consumers and crons need a Worker of their own: dev
 * bundles `src/worker.ts`, runs it with `wrangler dev` (under Node: Wrangler's request forwarding
 * doesn't work under Bun) and points the proxy's Durable Object and Workflow bindings at it
 * through Wrangler's dev registry. Both share the same `.wrangler/state`.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import {
  type AppConfig,
  mergeWranglerConfig,
  rebasePaths,
  type WranglerConfig,
  workerName,
} from './config.ts'
import { platformWorkerEntry, type WorkerExports } from './worker.ts'

/** `fyrqo dev` forwards this to the platform Worker's `scheduled` handler (`?cron=` picks the cron). */
export const DEV_SCHEDULED_PATH = '/_fyrqo/dev/scheduled'

/** What dev says when the Worker's own module (`worker`, as shown to the user) can't run: no Node.js. */
export const needsNode = (worker: string): string =>
  `cloudflare: ${worker} runs in dev with \`wrangler dev\`, which needs Node.js on PATH (it does not run under Bun); Durable Objects, queues and crons are off until then`

/** A running platform Worker. */
export interface PlatformWorker {
  /** Its Worker name, which the proxy's `script_name`s point at. */
  name: string
  /** Where it listens (for `/__scheduled`). */
  url: string
  stop: () => Promise<void>
}

const records = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
    : []

/**
 * The proxy's config: the app's, with its own Durable Object and Workflow classes reached through
 * the platform Worker (`script_name`), and no queue consumers (the platform Worker has them).
 */
export function proxyConfig(
  config: WranglerConfig,
  exports: WorkerExports,
  worker: string,
): WranglerConfig {
  const ours = (b: Record<string, unknown>): boolean =>
    !b.script_name && typeof b.class_name === 'string' && exports.classes.includes(b.class_name)
  const out: WranglerConfig = { ...config, name: `${worker}-fyrqo-dev` }
  const dos = config.durable_objects as { bindings?: unknown } | undefined
  if (dos?.bindings)
    out.durable_objects = {
      ...dos,
      bindings: records(dos.bindings).map((b) => (ours(b) ? { ...b, script_name: worker } : b)),
    }
  if (config.workflows)
    out.workflows = records(config.workflows).map((w) =>
      ours(w) ? { ...w, script_name: worker } : w,
    )
  const queues = config.queues as { consumers?: unknown } | undefined
  if (queues?.consumers) {
    const { consumers: _, ...rest } = queues
    out.queues = rest
  }
  delete out.migrations
  return out
}

/** The platform Worker's config: the app's bindings, migrations and settings, `main` its bundle. */
export function platformWorkerConfig(app: AppConfig, root: string): WranglerConfig {
  const { config } = mergeWranglerConfig(
    app.config,
    { target: 'workers', main: 'index.js', name: workerName(root) },
    app.file,
  )
  const { assets: _a, routes: _r, route: _rt, ...rest } = config
  return rest
}

/** A free local port. */
function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
  const port = server.port ?? 0
  server.stop(true)
  return port
}

/** Bundles `src/worker.ts` and starts `wrangler dev` on it; resolves once it answers. */
export async function startPlatformWorker(options: {
  root: string
  app: AppConfig
  userWorker: string
  exports: WorkerExports
  data: unknown
  dir: string
  node: string
  wrangler: string
  persistTo: string
  envFiles: string[]
  log: (message: string) => void
}): Promise<PlatformWorker> {
  const { dir } = options
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const entry = join(dir, 'entry.js')
  writeFileSync(entry, platformWorkerEntry(options.userWorker, options.exports, options.data))
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: join(dir, 'worker'),
    naming: 'index.js',
    target: 'browser',
    format: 'esm',
    external: ['cloudflare:*', 'node:*'],
    throw: false,
  })
  if (!built.success)
    throw new Error(
      `cloudflare: bundling ${relative(options.root, options.userWorker)} for dev failed:\n${built.logs.map(String).join('\n')}`,
    )
  const config = rebasePaths(
    platformWorkerConfig(options.app, options.root),
    dirname(options.app.file),
    join(dir, 'worker'),
  )
  const configFile = join(dir, 'worker', 'wrangler.json')
  writeFileSync(configFile, JSON.stringify(config, null, 2))
  const port = freePort()
  const url = `http://127.0.0.1:${port}`
  const proc = Bun.spawn(
    [
      options.node,
      options.wrangler,
      'dev',
      '-c',
      configFile,
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      '0',
      '--persist-to',
      options.persistTo,
      '--test-scheduled',
      '--show-interactive-dev-session=false',
      ...options.envFiles.flatMap((f) => ['--env-file', f]),
    ],
    {
      cwd: dirname(options.app.file),
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  // Its output: kept until it is ready (for errors), then the Worker's own logs, prefixed.
  let ready = false
  const early: string[] = []
  const pipe = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    let rest = ''
    const decoder = new TextDecoder()
    for await (const bytes of stream) {
      const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (!ready) early.push(line)
        // Its own requests (the readiness check, /__scheduled) are noise; queue runs and logs are not.
        else if (line.trim() && !/^\[wrangler:info\] (GET|POST|HEAD) /.test(line))
          options.log(`  worker: ${line}`)
      }
    }
  }
  void pipe(proc.stdout)
  void pipe(proc.stderr)
  // If dev exits without stopping it (Miniflare's own exit hook may exit first), it goes too.
  const orphan = (): void => {
    if (proc.exitCode === null) proc.kill('SIGTERM')
  }
  process.once('exit', orphan)
  const stop = async (): Promise<void> => {
    process.off('exit', orphan)
    if (proc.exitCode !== null) return
    proc.kill('SIGTERM')
    const done = await Promise.race([
      proc.exited.then(() => true),
      Bun.sleep(5000).then(() => false),
    ])
    if (!done) proc.kill('SIGKILL')
  }
  const deadline = Date.now() + 60_000
  while (!ready) {
    if (proc.exitCode !== null || Date.now() > deadline) {
      await stop()
      throw new Error(
        `cloudflare: wrangler dev for ${relative(options.root, options.userWorker)} ${proc.exitCode !== null ? `exited (${proc.exitCode})` : 'did not start in 60 s'}:\n${early.slice(-20).join('\n')}`,
      )
    }
    try {
      await fetch(url)
      ready = true
    } catch {
      await Bun.sleep(150)
    }
  }
  return { name: String(config.name), url, stop }
}
