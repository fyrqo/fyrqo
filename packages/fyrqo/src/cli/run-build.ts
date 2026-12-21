/**
 * Running what `fyrqo build` wrote: `fyrqo start` and `start()` of `fyrqo/serve` (RFC 0031 §3). A build folder is
 * served with the server options its build wrote, on the TypeScript server (Bun, Node or Deno) or its Rust binary.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { OUT_DIR } from '#config/defaults'
import { SERVICE_FILE } from '#config/defaults-services'
import { isRecord } from '#config/guards'
import { type AppLike, type Running, type ServeOptions, serve, withDeployArgs } from '#serve'

/** Where `start()` finds the service, and how it is deployed. */
export interface StartOptions {
  /** Server bindings for this instance only. */
  env?: Record<string, string>
  /** The build output holding each service's folder (`dist`), from the working directory. Default `dist`. */
  dist?: string
  /** Deploy-time flags (`--port`, `--host`, `--workers`, `--include`…): they win over the config. Default: none. */
  argv?: readonly string[]
}

/** What a built service's `service.json` says: its runtime and, for Rust, its binary. */
interface Built {
  runtime: string
  binary: string
}

/** The build's `handler`: the function `createApp` made (with its `start`, `stop` and `jobs`). */
const isHandler = (v: unknown): v is AppLike => typeof v === 'function'
/** The build's `serveOptions`: the JSON object it wrote from `server`. */
const isOptions = (v: unknown): v is ServeOptions => isRecord(v)

/** A JSON file's object, or `undefined`. */
function readJson(file: string): Record<string, unknown> | undefined {
  if (!existsSync(file)) return undefined
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
  return isRecord(value) ? value : undefined
}

/** The facts of the built service in `dir`, or why there are none. */
function builtService(dir: string, name: string): Built {
  const facts = readJson(join(dir, SERVICE_FILE))
  if (!facts)
    throw new Error(
      `[fyrqo] No built service "${name}" in ${dir}: run \`fyrqo build ${name}\` first.`,
    )
  return {
    runtime: typeof facts.runtime === 'string' ? facts.runtime : 'ts',
    binary: typeof facts.binary === 'string' ? facts.binary : 'app',
  }
}

/** Serves a build folder (`dist`, or a service's `dist/<name>`) on its runtime. */
export async function startBuild(
  dir: string,
  built: Built,
  argv: readonly string[] = [],
  env: Record<string, string> = {},
): Promise<Running> {
  if (built.runtime === 'rust') return startRust(dir, built.binary, argv, env)
  const entry = join(dir, 'server', 'entry.js')
  if (!existsSync(entry))
    throw new Error(`[fyrqo] No server build in ${dir}: run \`fyrqo build\` first.`)
  const mod: unknown = await import(entry)
  const handler: unknown = isRecord(mod) ? mod.handler : undefined
  const served: unknown = isRecord(mod) ? mod.serveOptions : undefined
  if (!isHandler(handler) || !isOptions(served))
    throw new Error(`[fyrqo] ${entry} is not a Fyrqo server build: run \`fyrqo build\` again.`)
  // As the Bun adapter's entry does: the build's options, its client files beside it.
  return serve(
    handler,
    {
      ...served,
      env: { ...served.env, ...env },
      static: { ...served.static, dir: join(dir, 'client') },
    },
    argv,
  )
}

/** The Rust server binary of a build, run with the flags given; it reads the build in `dir`. */
async function startRust(
  dir: string,
  binary: string,
  argv: readonly string[],
  env: Record<string, string>,
): Promise<Running> {
  const file = join(dir, 'server', process.platform === 'win32' ? `${binary}.exe` : binary)
  if (!existsSync(file))
    throw new Error(`[fyrqo] No Rust server in ${dir}: run \`fyrqo build --runtime rust\` first.`)
  const written = readJson(join(dir, 'server', 'serve.json'))
  const deployed = withDeployArgs(isOptions(written) ? written : {}, argv)
  const { spawn } = await import('node:child_process')
  const child = spawn(file, [...argv], {
    env: { ...process.env, ...env, FYRQO_DIST: dir },
    stdio: 'inherit',
  })
  const exited = new Promise<void>((done) => child.once('exit', () => done()))
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => child.kill(signal))
  const host = deployed.host === '0.0.0.0' || deployed.host === '::' ? 'localhost' : deployed.host
  return {
    url: new URL(`http://${host.includes(':') ? `[${host}]` : host}:${deployed.port}/`),
    port: deployed.port,
    async stop() {
      child.kill('SIGTERM')
      await exited
    },
  }
}

/**
 * Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process: the TypeScript server with
 * its `serveOptions`, or its Rust binary. Its port, host and TLS are the config's; `argv` and `PORT` / `HOST` win.
 */
export async function start(name: string, options: StartOptions = {}): Promise<Running> {
  const dir = resolve(options.dist ?? OUT_DIR, name)
  return startBuild(dir, builtService(dir, name), options.argv ?? [], options.env)
}
