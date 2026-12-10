import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { ASSETS_PREFIX, CACHE_IMMUTABLE, DEV_PORT, TYPES_DIR } from '@fyrqo/config/defaults'
import { add } from './add.ts'
import { writeAppTypes, writeRouteTypes } from './app-types.ts'
import { build, channelFiles, checkBudgets } from './build.ts'
import { loadConfig } from './config.ts'
import { findCrates } from './crates.ts'
import { dev } from './dev.ts'
import { i18nCommand } from './i18n/command.ts'
import { localeTypes } from './i18n/index.ts'
import { tauriIcons } from './icons.ts'
import { migrateTypedRoutes } from './migrate.ts'
import { generatePreviews } from './og.ts'
import { finishStatic, prerenderPages } from './prerender.ts'
import { preview } from './preview.ts'
import {
  buildRust,
  buildWorker,
  cargoBin,
  checkPortable,
  fyrqoDep,
  localCrates,
  type RustWorkerOptions,
  writeRustTypes,
} from './rust.ts'

const VERSION: string = (await Bun.file(join(import.meta.dir, '..', 'package.json')).json()).version

const HELP = `fyrqo ${VERSION}

Usage: fyrqo <command> [options]

Commands:
  dev       Start the dev server with live reload
  build     Build for production (runs the configured adapter)
  preview   Serve the production build locally
  add       Add npm packages, crates with crate:<name> (fyrqo add zod crate:argon2), or cloudflare
  sync      Write generated types (.fyrqo/types: routes, CSS imports, rust: imports, locales, adapter bindings)
  i18n <extract|status|check|add|prune>  Translation catalogs: update from the code, coverage,
            CI gate (check --min 95 --no-fuzzy --no-ai), add a locale (add es-MX --from es), drop obsolete entries
  migrate typed-routes  Rewrite PageProps<ReturnType<typeof loader>> in route files to PageProps<'/route'>
  tauri init  Scaffold src-tauri for desktop and mobile (--identifier com.example.app)

Options:
  --runtime <ts|rust>  Backend runtime (default: config \`backend.runtime\`, env FYRQO_RUNTIME, else ts)
  --mode <app|api>     app: pages, frontend and API; api: API only (env FYRQO_MODE)
  --port <n>           Port (default: config \`port\`; preview uses the next one; the next free port if taken)
  --strict-port        Fail instead of moving to the next free port
  --root <dir>         Project root (default: current directory)
  --cf-env <name>      Cloudflare: the wrangler environment to build, sync or dev for (env CLOUDFLARE_ENV)
  -v, --version
  -h, --help
`

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export async function run(args: string[]): Promise<void> {
  const [command] = args
  const root = resolve(flag(args, '--root') ?? process.cwd())
  const portArg = flag(args, '--port')
  const port = portArg ? Number(portArg) : undefined
  const strict = args.includes('--strict-port')
  const overrides = { runtime: flag(args, '--runtime'), mode: flag(args, '--mode') }
  // Read by @fyrqo/adapter-cloudflare, under the name Cloudflare's own tools use.
  const cfEnv = flag(args, '--cf-env')
  if (cfEnv) process.env.CLOUDFLARE_ENV = cfEnv

  if (!command || command === '-h' || command === '--help') {
    console.log(HELP)
    return
  }
  if (command === '-v' || command === '--version') {
    console.log(VERSION)
    return
  }
  if (command === 'dev') return dev(root, port, strict, overrides)
  if (command === 'sync') {
    const config = await loadConfig(root, 'dev', overrides)
    const crates = findCrates(root, config.backend.crate)
    writeAppTypes(root)
    if (config.routes.types) {
      const r = await writeRouteTypes(
        root,
        config.srcDir,
        channelFiles(config.srcDir),
        crates.length > 0,
      )
      console.log(`  .fyrqo/types/routes.d.ts: ${r.routes} route${r.routes === 1 ? '' : 's'}`)
      if (crates.length) console.log('  .fyrqo/rust/routes.rs: for fyrqo::routes!()')
    }
    writeRustTypes(root, crates)
    if (config.i18n) {
      // `ctx.locale` and `Locale`: the configured locales.
      mkdirSync(join(root, TYPES_DIR), { recursive: true })
      writeFileSync(join(root, TYPES_DIR, 'i18n.d.ts'), localeTypes(config.i18n))
      console.log(`  .fyrqo/types/i18n.d.ts: ${config.i18n.locales.length} locales`)
    }
    const n = crates.reduce((a, c) => a + c.exports.length, 0)
    console.log(
      `  .fyrqo/types/rust.d.ts: ${n} Rust function${n === 1 ? '' : 's'} from ${crates.length} crate${crates.length === 1 ? '' : 's'}`,
    )
    await config.adapter?.types?.({
      root,
      srcDir: config.srcDir,
      log: (m) => console.log(`  ${m}`),
    })
    return
  }
  if (command === 'i18n') {
    const config = await loadConfig(root, 'dev', overrides)
    await i18nCommand(config, args.slice(1), (m) => console.log(`  ${m}`))
    return
  }
  if (command === 'migrate') {
    if (args[1] !== 'typed-routes') {
      console.error('Usage: fyrqo migrate typed-routes')
      process.exitCode = 1
      return
    }
    const config = await loadConfig(root, 'dev', overrides)
    const changed = await migrateTypedRoutes(root, config.srcDir)
    for (const f of changed) console.log(`  ${f}`)
    console.log(`  ${changed.length} route file${changed.length === 1 ? '' : 's'} migrated`)
    return
  }
  if (command === 'add') {
    const config = await loadConfig(root, 'dev', overrides)
    const names = args
      .slice(1)
      .filter(
        (a, i, all) =>
          !a.startsWith('-') &&
          !['--root', '--port', '--runtime', '--mode', '--cf-env'].includes(all[i - 1] ?? ''),
      )
    await add(config, names, {
      dev: args.includes('-d') || args.includes('--dev'),
      cargo: cargoBin(),
      fyrqoDep: fyrqoDep('fyrqo', localCrates(config.rust.fyrqo)),
      version: VERSION,
    })
    return
  }
  if (command === 'tauri') {
    if (args[1] !== 'init')
      throw new Error('Usage: fyrqo tauri init [--identifier com.example.app]')
    const config = await loadConfig(root, 'dev', overrides)
    let init: typeof import('@fyrqo/target-tauri/init')
    try {
      init = await import('@fyrqo/target-tauri/init')
    } catch {
      throw new Error(
        'Install the Tauri target first: bun add -d @fyrqo/target-tauri @tauri-apps/api',
      )
    }
    const pkg = (await Bun.file(join(root, 'package.json'))
      .json()
      .catch(() => ({}))) as {
      name?: string
    }
    const name = pkg.name ?? basename(root)
    const local = localCrates(config.rust.fyrqo)
    const written = init.tauriInit({
      root,
      name,
      identifier:
        flag(args, '--identifier') ?? `com.example.${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      runtime: config.backend.runtime,
      outDir: config.outDir,
      devUrl: `http://localhost:${port ?? config.port ?? DEV_PORT}`,
      crates: findCrates(root, config.backend.crate).map((c) => ({
        package: c.package,
        dir: c.dir,
      })),
      fyrqoDep: fyrqoDep('fyrqo', local),
      fyrqoTauriDep: fyrqoDep('fyrqo-tauri', local),
    })
    if (config.icon) written.push(...(await tauriIcons(config.icon, join(root, 'src-tauri'), root)))
    for (const f of [...new Set(written)]) console.log(`  + ${f}`)
    const configured = config.adapter?.name === '@fyrqo/target-tauri'
    console.log(`
${configured ? '' : "  Add the target to fyrqo.config.ts:  adapter: tauri()  (from '@fyrqo/target-tauri')\n"}  Then: bun run build, and bunx @tauri-apps/cli dev (or build; android init / ios init for mobile).
${config.icon ? '' : "  Icons: set icon: 'src/icon.svg' in fyrqo.config.ts (a placeholder was written); every build updates them.\n"}`)
    return
  }
  if (command === 'preview') return preview(root, port, strict, overrides)
  if (command === 'build') {
    const started = performance.now()
    const config = await loadConfig(root, 'production', overrides)
    const log = (m: string): void => console.log(`  ${m}`)
    // \`portable: true\` (the default): the app must stay translatable to the Rust runtime.
    const problem = config.backend.runtime === 'ts' ? await checkPortable(config) : null
    if (problem) throw new Error(problem)
    const result = await build(config)
    console.log(`\n  \x1b[38;5;208mfyrqo\x1b[0m build → ${relative(root, config.outDir)}`)
    checkBudgets(config, result, log)
    const rust = config.backend.runtime === 'rust'
    const adapter =
      config.adapter ??
      (rust
        ? (await import('@fyrqo/adapter-rust')).rustAdapter()
        : (await import('@fyrqo/adapter-bun')).bunAdapter())
    // The Rust binary prerenders its own pages; adapter-static prerenders every page itself.
    const native = rust ? await buildRust(config, log) : undefined
    const prerendered = native
      ? native.prerendered
      : adapter.name === '@fyrqo/adapter-static'
        ? []
        : await prerenderPages(result.serverEntry, result.clientDir, log)
    const og = config.og
    const previews = og
      ? async (dir: string, paths: string[]) => {
          await generatePreviews({ root, clientDir: dir, paths, options: og, log })
        }
      : undefined
    if (previews && prerendered.length > 0) await previews(result.clientDir, prerendered)
    finishStatic(result.clientDir, join(config.outDir, 'server'), prerendered, log)
    const icon = config.icon
    await adapter.build({
      ...(native
        ? {
            rust: {
              binary: native.binary,
              appRs: join(config.rust.genDir, 'src', 'app.rs'),
              worker: (out: string, options?: RustWorkerOptions) =>
                buildWorker(config, out, log, options),
            },
          }
        : {}),
      root,
      outDir: config.outDir,
      clientDir: result.clientDir,
      srcDir: config.srcDir,
      serverEntry: result.serverEntry,
      prerendered,
      headers: result.headers,
      immutable: {
        prefix: config.server.static?.immutablePrefix ?? ASSETS_PREFIX,
        cacheControl: config.server.static?.immutableCacheControl ?? CACHE_IMMUTABLE,
      },
      ...(icon ? { icons: { tauri: (dir: string) => tauriIcons(icon, dir, root) } } : {}),
      ...(previews ? { previews } : {}),
      backend: { runtime: config.backend.runtime, mode: config.backend.mode },
      images: {
        loader: config.images.loader,
        widths: config.images.widths,
        quality: config.images.quality.loader,
        remote: config.images.remote,
      },
      log,
    })
    console.log(`  done in ${Math.round(performance.now() - started)} ms\n`)
    return
  }
  console.error(`Unknown command "${command}".\n`)
  console.log(HELP)
  process.exitCode = 1
}
