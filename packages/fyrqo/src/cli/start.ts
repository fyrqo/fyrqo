/**
 * `fyrqo start [name…]`: runs what `fyrqo build` wrote, as production does. Without `services`, the app's build;
 * with them, the service named (`fyrqo start billing`) in this process, or several (all without a name) each in a
 * process of its own, so one that stops leaves the others running. Deploy-time flags and `PORT` / `HOST` win.
 */
import cluster from 'node:cluster'
import { join } from 'node:path'
import { START_PARENT_ENV } from '#config/defaults-services'
import { loadConfig } from './config.ts'
import { bindingsFor } from './env.ts'
import { runLimited } from './resource-host.ts'
import { resourceArgs } from './resource-options.ts'
import { start, startBuild } from './run-build.ts'

/** Flags that name one server's address: with several services they would collide, so each keeps its own. */
const ONE_SERVER = new Set(['--port', '--strict-port'])

/** The flags the server reads: the command's own, without the service names and the CLI's `--root <dir>`. */
function serverFlags(argv: readonly string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--root') i++
    else if (!a.startsWith('--root=')) out.push(a)
  }
  return out
}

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

/** Runs one or more built services (or the app's build). `argv`: the command's own arguments. */
export async function startCommand(
  root: string,
  names: readonly string[],
  argv: readonly string[],
): Promise<void> {
  const config = await loadConfig(root, 'production')
  const services = Object.keys(config.services)
  const flags = serverFlags(argv)
  const selected = names.length ? names : services
  let env: Record<string, string> = {}
  if (selected.length <= 1) {
    const name = selected[0]
    const target = name ? await loadConfig(root, 'production', {}, name) : config
    env = bindingsFor(target.env, process.env)
    const resources = { ...target.resources, ...resourceArgs(flags, process.env, name) }
    if (
      !cluster.isWorker &&
      (await runLimited(root, resources, ['start', ...selected, ...flags, '--root', root]))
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
      flags,
    )
    if (!cluster.isWorker) console.log(`\n  fyrqo start at ${running.url}\n`)
    return
  }
  for (const name of names)
    if (!services.includes(name))
      throw new Error(`[fyrqo] No service "${name}": the config has ${services.join(', ')}.`)
  const wanted = names.length > 0 ? names : services
  const [only] = wanted
  if (wanted.length === 1 && only !== undefined) {
    const running = await start(only, { dist: config.outDir, argv: flags, env })
    // Each worker process (`server.workers`) runs this too: the line is said once.
    if (cluster.isWorker) return
    console.log(`\n  fyrqo start ${only} at ${running.url}\n`)
    if (process.env[START_PARENT_ENV] === '1') stopWithParent(running)
    return
  }
  // Several: a process each. `--port` would be the same for all, so each keeps its configured one.
  const shared: string[] = []
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i] ?? ''
    if (ONE_SERVER.has(f) || f.startsWith('--port=')) {
      console.warn(
        `  [fyrqo] ${f} names one server: each of ${wanted.join(', ')} keeps its own port`,
      )
      if (f === '--port') i++
      continue
    }
    shared.push(f)
  }
  const bin = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
  const children = wanted.map((name) =>
    Bun.spawn([process.execPath, bin, 'start', name, ...shared, '--root', root], {
      // A pipe this process holds and never writes: it closes when this process ends, however it ends.
      stdin: 'pipe',
      stdout: 'inherit',
      stderr: 'inherit',
      env: { ...process.env, [START_PARENT_ENV]: '1' },
    }),
  )
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      for (const c of children) c.kill(signal)
    })
  const codes = await Promise.all(children.map((c) => c.exited))
  const failed = codes.findIndex((c) => c !== 0)
  if (failed >= 0) process.exitCode = codes[failed] ?? 1
}
