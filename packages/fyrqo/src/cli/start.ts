/**
 * `fyrqo start [name…]`: runs what `fyrqo build` wrote, as production does. Without `services`, the app's build;
 * with them, the service named (`fyrqo start billing`) in this process, or several (all without a name) each in a
 * process and on an address of its own, so one that stops leaves the others running. Deploy-time flags and `PORT` /
 * `HOST` win; with several, `--port` and `PORT` are where the ports of those without one start.
 */
import cluster from 'node:cluster'
import { join } from 'node:path'
import { readEnv } from '#config'
import { ENV_JOBS, ENV_PORT, SERVER_PORT } from '#config/defaults'
import { START_PARENT_ENV } from '#config/defaults-services'
import { deployAddress, parseArgs } from '#serve'
import {
  type ListeningApp,
  needsPort,
  placeApps,
  sharedAddresses,
  withOwnPort,
} from './addresses.ts'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { bindingsFor } from './env.ts'
import { runLimited } from './resource-host.ts'
import { resourceArgs, resourceFlags } from './resource-options.ts'
import { builtOptions, builtSchedules, start, startBuild } from './run-build.ts'
import { schedulesNote } from './shared-schedules.ts'
import { onEachSignal } from './signals.ts'

/** `argv` without the options `names`, each with its value. */
function without(argv: readonly string[], names: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (names.includes(a)) i++
    else if (!names.some((name) => a.startsWith(`${name}=`))) out.push(a)
  }
  return out
}

/** The limits that this command sets for the server's process: the server does not read them. */
const LIMITS = resourceFlags.filter((name) => name !== '--usage' && name !== '--workers')

/**
 * A service `fyrqo start` runs in a process of its own stops when that command ends: its stdin, a pipe the command
 * holds, closes then. A signal would be forwarded too, but a command killed with SIGKILL forwards nothing.
 */
function stopWithParent(running: { stop(): Promise<void> }): void {
  const stop = (): void => {
    void running.stop().finally(() => process.exit(0))
  }
  process.stdin.on('end', stop)
  process.stdin.on('close', stop)
  process.stdin.resume()
}

/** Each app as its build serves it with these flags, on an address of its own; two with the same one are an error. */
function placed(
  config: ResolvedConfig,
  names: readonly string[],
  flags: readonly string[],
): ListeningApp[] {
  const args = parseArgs(flags)
  const { port, host } = deployAddress(args)
  const only = (args.jobs ?? readEnv(ENV_JOBS)) === 'only'
  const apps = names.map((name) =>
    withOwnPort(config, {
      name,
      server: {
        ...builtOptions(join(config.outDir, name)),
        ...(only ? { jobs: 'only' } : {}),
        // As for one server: a host given now replaces the addresses of the build.
        ...(host === undefined ? {} : { host, listen: [] }),
      },
    }),
  )
  if (port !== undefined && !only && !apps.some(needsPort))
    console.warn(
      `  [fyrqo] ${args.port === undefined ? 'PORT' : '--port'} ${port} is not used: ${names.join(', ')} have an address of their own`,
    )
  const all = placeApps(apps, port ?? config.server.port ?? SERVER_PORT)
  const shared = sharedAddresses(all)
  if (shared.length > 0)
    throw new Error(shared.map(({ message, fix }) => `[fyrqo] ${message}, so ${fix}`).join('\n'))
  return all
}

/** Says which app runs the schedules of a jobs folder that several have, unless this start runs no jobs. */
function saySchedules(dist: string, names: readonly string[], flags: readonly string[]): void {
  if ((parseArgs(flags).jobs ?? readEnv(ENV_JOBS)) === 'off') return
  const notes = names.flatMap((name) => {
    const schedules = builtSchedules(join(dist, name))
    if (!schedules) return []
    const here = schedules.run.some((app) => names.includes(app))
    return `${schedulesNote(schedules)}${here ? '' : '. This start has none of them.'}`
  })
  for (const note of new Set(notes)) console.log(`  [fyrqo] ${note}`)
}

/** Runs several built services, a process each, until they have all ended. */
async function startTogether(
  config: ResolvedConfig,
  names: readonly string[],
  flags: readonly string[],
  own: readonly string[],
): Promise<void> {
  const apps = placed(config, names, without(flags, LIMITS))
  // `--port` was for all of them: each gets its own.
  const shared = flags.filter(
    (f, i) => f !== '--port' && flags[i - 1] !== '--port' && !f.startsWith('--port='),
  )
  const bin = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
  const children = apps.map(({ name, server }) => {
    const port = server.listen?.length ? '' : `${server.port ?? ''}`
    const at = port ? ['--port', port] : []
    return Bun.spawn(
      [process.execPath, bin, 'start', name, ...shared, ...at, '--root', config.root, ...own],
      {
        // A pipe this process holds and never writes: it closes when this process ends, however it ends.
        stdin: 'pipe',
        stdout: 'inherit',
        stderr: 'inherit',
        // Empty for an app with a `listen`, which a `PORT` would replace (a `.env` file's too).
        env: { ...process.env, [ENV_PORT]: port, [START_PARENT_ENV]: '1' },
      },
    )
  })
  onEachSignal((signal) => {
    for (const c of children) c.kill(signal)
  })
  const codes = await Promise.all(children.map((c) => c.exited))
  const failed = codes.findIndex((c) => c !== 0)
  if (failed >= 0) process.exitCode = codes[failed] ?? 1
}

/** Runs one or more built services (or the app's build). `argv`: the options; `own`: `--` and the app's own ones. */
export async function startCommand(
  root: string,
  names: readonly string[],
  argv: readonly string[],
  own: readonly string[] = [],
): Promise<void> {
  const config = await loadConfig(root, 'production')
  const services = Object.keys(config.services)
  const given = without(argv, ['--root'])
  const flags = without(given, LIMITS)
  const selected = names.length ? names : services
  let env: Record<string, string> = {}
  if (selected.length <= 1) {
    const name = selected[0]
    const target = name ? await loadConfig(root, 'production', {}, name) : config
    env = bindingsFor(target.env, process.env)
    const resources = { ...target.resources, ...resourceArgs(given, process.env, name) }
    if (
      !cluster.isWorker &&
      (await runLimited(root, resources, ['start', ...selected, ...given, '--root', root, ...own]))
    )
      return
    if (resources.usage !== undefined) flags.push(`--usage=${resources.usage}`)
    if (resources.workers !== undefined && !process.env.FYRQO_WORKERS)
      flags.push(`--workers=${resources.workers}`)
  }
  if (services.length === 0) {
    if (names.length > 0)
      throw new Error(`[fyrqo] No service "${names[0]}": the config has no \`services\`.`)
    const running = await startBuild(
      config.outDir,
      { runtime: config.backend.runtime, binary: config.rust.binary },
      [...flags, ...own],
    )
    if (!cluster.isWorker) console.log(`\n  fyrqo start at ${running.url}\n`)
    return
  }
  for (const name of names)
    if (!services.includes(name))
      throw new Error(`[fyrqo] No service "${name}": the config has ${services.join(', ')}.`)
  const wanted = names.length > 0 ? names : services
  if (!cluster.isWorker && process.env[START_PARENT_ENV] !== '1')
    saySchedules(config.outDir, wanted, flags)
  const [only] = wanted
  if (wanted.length === 1 && only !== undefined) {
    const running = await start(only, { dist: config.outDir, argv: [...flags, ...own], env })
    // Each worker process (`server.workers`) runs this too: the line is said once.
    if (cluster.isWorker) return
    console.log(`\n  fyrqo start ${only} at ${running.url}\n`)
    if (process.env[START_PARENT_ENV] === '1') stopWithParent(running)
    return
  }
  return startTogether(config, wanted, given, own)
}
