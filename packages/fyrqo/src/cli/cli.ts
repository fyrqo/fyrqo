import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { ASSETS_PREFIX, CACHE_IMMUTABLE, DEV_PORT, TYPES_DIR } from '#config/defaults'
import { FEATURE_PACKAGES } from '#config/packages'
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
import { migrateOnePackage } from './one-package.ts'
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

const PKG: unknown = await Bun.file(join(import.meta.dir, '..', '..', 'package.json')).json()
const VERSION: string = field(PKG, 'version') ?? '0.0.0'

/** A string field of a JSON object, if it is one. */
function field(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v: unknown = Reflect.get(value, key)
  return typeof v === 'string' ? v : undefined
}

const HELP = `fyrqo ${VERSION}

Usage: fyrqo <command> [options]

Commands:
  dev       Start the dev server with live reload
  build     Build for production (runs the configured adapter)
  preview   Serve the production build locally
  add       Add npm packages, crates with crate:<name> (fyrqo add zod crate:argon2), or what a feature needs:
            images, icons, og, cloudflare, tauri (each runs the install command its docs give)
  sync      Write generated types (.fyrqo/types: routes, CSS imports, rust: imports, locales, adapter bindings)
  i18n <extract|status|check|add|prune>  Translation catalogs: update from the code, coverage,
            CI gate (check --min 95 --no-fuzzy --no-ai), add a locale (add es-MX --from es), drop obsolete entries
  migrate typed-routes  Rewrite PageProps<ReturnType<typeof loader>> in route files to PageProps<'/route'>
  migrate one-package   Move from the @fyrqo/* packages to fyrqo alone: imports, tsconfig, package.json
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
  // Read by the Cloudflare adapter, under the name Cloudflare's own tools use.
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
    if (args[1] === 'one-package') {
      // No loadConfig: the app's config may import an @fyrqo/* package that is already uninstalled.
      // og's packages are the app's own (RFC 0013): added at their latest release, which the install then pins.
      const og = Object.fromEntries(FEATURE_PACKAGES.og.packages.map((name) => [name, 'latest']))
      const r = migrateOnePackage(root, VERSION, og)
      for (const f of r.changed) console.log(`  ${f}`)
      for (const { file, specifiers } of r.internal)
        console.warn(
          `  ${file}: ${specifiers.join(', ')} is internal to fyrqo now; use its public entry points`,
        )
      console.log(`  ${r.changed.length} file${r.changed.length === 1 ? '' : 's'} changed`)
      if (r.removed.length)
        console.log(`  removed ${r.removed.join(', ')}; run your package manager's install`)
      if (r.internal.length) process.exitCode = 1
      return
    }
    if (args[1] !== 'typed-routes') {
      console.error('Usage: fyrqo migrate <typed-routes|one-package>')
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
    })
    return
  }
  if (command === 'tauri') {
    if (args[1] !== 'init')
      throw new Error('Usage: fyrqo tauri init [--identifier com.example.app]')
    const config = await loadConfig(root, 'dev', overrides)
    // The target is part of fyrqo; only the app's client code needs @tauri-apps/api.
    const init = await import('#targets/tauri/init')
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
${configured ? '' : "  Add the target to fyrqo.config.ts:  adapter: tauri()  (from 'fyrqo/tauri')\n"}  Then: bun run build, and bunx @tauri-apps/cli dev (or build; android init / ios init for mobile).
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
        ? (await import('#adapters/rust')).rustAdapter()
        : (await import('#adapters/bun')).bunAdapter())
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
