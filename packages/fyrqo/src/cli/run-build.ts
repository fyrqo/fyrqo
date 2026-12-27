/**
 * Running what `fyrqo build` wrote: `fyrqo start` and `start()` of `fyrqo/serve` (RFC 0031 §3). A build folder is
 * served with the server options its build wrote, on the TypeScript server (Bun, Node or Deno), its Rust binary or its server in Duoryn.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { builtEndpoints } from '#adapters/utils/endpoints'
import { OUT_DIR } from '#config/defaults'
import { DUORYN_FRONT } from '#config/defaults-duoryn'
import { SERVICE_FILE } from '#config/defaults-services'
import { isRecord } from '#config/guards'
import {
  type AppLike,
  addressText,
  type Running,
  type ServeOptions,
  serve,
  withDeployArgs,
} from '#serve'
import { type ListeningApp, sharedAddresses } from './addresses.ts'
import { RUNTIMES } from './runtimes.ts'
import type { SharedSchedules } from './shared-schedules.ts'
import { onEachSignal } from './signals.ts'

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

const isNames = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((name) => typeof name === 'string')

/** Who runs the schedules of the jobs folder that the built service in `dir` shares with others, if it does. */
export function builtSchedules(dir: string): SharedSchedules | undefined {
  const facts = readJson(join(dir, SERVICE_FILE))?.schedules
  if (!isRecord(facts) || typeof facts.folder !== 'string') return undefined
  const { folder, run, left } = facts
  return isNames(run) && isNames(left) ? { folder, run, left } : undefined
}

/** The server options the build in `dir` wrote (`{}` without a build). */
export function builtOptions(dir: string): ServeOptions {
  const written = readJson(join(dir, 'server', 'serve.json'))
  return isOptions(written) ? written : {}
}

/** The facts of the built service in `dir`, or why there are none. */
function builtService(dir: string, name: string): Built {
  const facts = readJson(join(dir, SERVICE_FILE))
  if (!facts)
    throw new Error(
      `[fyrqo] No built service "${name}" in ${dir}: run \`fyrqo build ${name}\` first.`,
    )
  const runtime = typeof facts.runtime === 'string' ? facts.runtime : 'ts'
  if (!RUNTIMES.some((known) => known === runtime))
    throw new Error(
      `[fyrqo] The service "${name}" was built for the runtime "${runtime}", which this version of Fyrqo does not know (it runs ${RUNTIMES.join(', ')}). Build it again with \`fyrqo build ${name}\`, or start it with the version of Fyrqo that built it.`,
    )
  return {
    runtime,
    binary: typeof facts.binary === 'string' ? facts.binary : 'app',
  }
}

/** Whether the build in `dir` is a server in Duoryn with the app's Rust server behind it. */
export const hasFront = (dir: string): boolean => existsSync(join(dir, 'server', DUORYN_FRONT))

/** Serves a build folder (`dist`, or a service's `dist/<name>`) on its runtime. */
export async function startBuild(
  dir: string,
  built: Built,
  argv: readonly string[] = [],
  env: Record<string, string> = {},
): Promise<Running> {
  // With Rust in the app, the Rust server starts the program.
  if (built.runtime === 'duoryn' && !hasFront(dir)) return startDuoryn(dir, argv, env)
  if (built.runtime !== 'ts') return startRust(dir, built.binary, argv, env)
  const entry = join(dir, 'server', 'entry.js')
  if (!existsSync(entry))
    throw new Error(`[fyrqo] No server build in ${dir}: run \`fyrqo build\` first.`)
  const mod: unknown = await import(entry)
  const handler: unknown = isRecord(mod) ? mod.handler : undefined
  const served: unknown = isRecord(mod) ? mod.serveOptions : undefined
  if (!isHandler(handler) || !isOptions(served))
    throw new Error(`[fyrqo] ${entry} is not a Fyrqo server build: run \`fyrqo build\` again.`)
  // As the Bun adapter's entry does: the build's options, its client files beside it.
  const endpoints = builtEndpoints(join(dir, 'server'))
  return serve(
    handler,
    {
      ...served,
      env: { ...served.env, ...env },
      static: { ...served.static, dir: join(dir, 'client'), endpoints },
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
  return startProgram(file, [], dir, argv, { ...env, FYRQO_DIST: dir })
}

/** The server in Duoryn of a build: its entry starts the program, and the processes with the JavaScript. */
async function startDuoryn(
  dir: string,
  argv: readonly string[],
  env: Record<string, string>,
): Promise<Running> {
  const entry = join(dir, 'index.js')
  if (!existsSync(entry))
    throw new Error(
      `[fyrqo] No server in Duoryn in ${dir}: run \`fyrqo build --runtime duoryn\` first.`,
    )
  return startProgram(process.versions.bun ? process.execPath : 'bun', [entry], dir, argv, env)
}

/** Runs a server that is a program of its own, for as long as this process runs. */
async function startProgram(
  command: string,
  before: readonly string[],
  dir: string,
  argv: readonly string[],
  env: Record<string, string>,
): Promise<Running> {
  const deployed = withDeployArgs(builtOptions(dir), argv)
  const { spawn } = await import('node:child_process')
  const child = spawn(command, [...before, ...argv], {
    env: { ...process.env, ...env },
    stdio: 'inherit',
  })
  const remove = onEachSignal((signal) => child.kill(signal))
  const exited = new Promise<void>((done) => {
    child.once('exit', (code, signal) => {
      remove()
      // A server that failed is a command that failed; one that a stop signal ended has not.
      if (code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGINT') process.exitCode = code ?? 1
      done()
    })
  })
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

/** An app `start()` runs: its build, and the flags it was started with. */
interface Started {
  name: string
  dir: string
  argv: readonly string[]
}

/** The apps this process runs. */
const started = new Set<Started>()

/** Where an app listens, as the server reads it. */
function listening({ name, dir, argv }: Started): ListeningApp {
  const { addresses, host, admin, jobs } = withDeployArgs(builtOptions(dir), argv)
  const listen = addresses.map(addressText)
  return { name, server: { listen, host, jobs, ...(admin ? { admin } : {}) } }
}

/**
 * Launches the built service `name` (`dist/<name>/`, from `fyrqo build`) in this process: the TypeScript server with
 * its `serveOptions`, or its server in Rust or Duoryn. Its port, host and TLS are the config's; `argv` and `PORT` / `HOST` win.
 * A second service needs an address of its own: `argv: ['--port', '4000']`, or a `port` in the config.
 */
export async function start(name: string, options: StartOptions = {}): Promise<Running> {
  const dir = resolve(options.dist ?? OUT_DIR, name)
  const built = builtService(dir, name)
  const app: Started = { name, dir, argv: options.argv ?? [] }
  const [shared] = started.size > 0 ? sharedAddresses([...started, app].map(listening)) : []
  if (shared)
    throw new Error(`[fyrqo] ${shared.message}, so start ${name} with \`argv: ['--port', …]\``)
  started.add(app)
  try {
    const running = await startBuild(dir, built, app.argv, options.env)
    return {
      ...running,
      stop: () => running.stop().finally(() => started.delete(app)),
    }
  } catch (e) {
    started.delete(app)
    throw e
  }
}
