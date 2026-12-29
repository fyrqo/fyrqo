/**
 * Compiles the server of an app for `fyrqo dev` on the runtime that it is built for (RFC 0049), in a process of its own:
 * the dev server answers meanwhile, and the next save ends it.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from './build.ts'
import type { ResolvedConfig } from './config.ts'
import { type CompiledRuntime, PROGRAM_MARK, type Programmed } from './dev-runtime.ts'
import { type DevBundle, devProgram } from './duo-build.ts'
import { buildRustServer } from './rust.ts'
import { loadServices } from './service-run.ts'

/** The Rust server, in `dir` with the files that it reads: those of a build, but its pages are the dev server's. */
async function rustServer(
  app: ResolvedConfig,
  { manifest, options }: DevBundle,
  dir: string,
): Promise<{ file: string; stays: string[] }> {
  rmSync(dir, { recursive: true, force: true })
  // A crate of its own: that of `fyrqo build` stays as it is.
  const rust = { ...app.rust, release: false, genDir: join(app.workDir, 'dev', 'rust') }
  const config = { ...app, outDir: dir, rust }
  await build(config, { dev: true, outDir: dir, staged: true })
  for (const [name, value] of Object.entries({ manifest, options }))
    writeFileSync(join(dir, 'server', `${name}.json`), JSON.stringify(value))
  // Nothing waits for a free processor: a machine that somebody works at is not a server.
  const { limits } = config.server
  writeFileSync(
    join(dir, 'server', 'serve.json'),
    JSON.stringify({ limits, reserve: 0, listen: [`unix:${join(dir, 'socket')}`] }),
  )
  const { binary, stays } = await buildRustServer(config, () => {}, [], true)
  return { file: binary, stays }
}

/** The program of the app `service` of `root`, whose bundle for development is `bundle`. `dir`: where it may write. */
async function programOf(
  root: string,
  service: string,
  runtime: CompiledRuntime,
  dir: string,
  bundle: DevBundle,
): Promise<Programmed> {
  try {
    const { app, services } = await loadServices(root, 'dev', { runtime })
    const config = services.find((one) => one.service?.name === service) ?? app
    return await (runtime === 'rust' ? rustServer(config, bundle, dir) : devProgram(config, bundle))
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) }
  }
}

// The app's modules may write to the same output, so the answer has a mark.
if (import.meta.main) {
  const [root = '', service = '', runtime = '', dir = ''] = process.argv.slice(2)
  const target = runtime === 'rust' ? 'rust' : 'duoryn'
  const made = await programOf(root, service, target, dir, await Bun.stdin.json())
  await Bun.write(Bun.stdout, `\n${PROGRAM_MARK}${JSON.stringify(made)}\n`)
  process.exit(0)
}
