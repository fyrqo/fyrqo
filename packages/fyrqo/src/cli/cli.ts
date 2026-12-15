import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import {
  CACHE_IMMUTABLE,
  DEV_PORT,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  SBOM_FILE,
} from '#config/defaults'
import { FEATURE_PACKAGES } from '#config/packages'
import type { RouteDef } from '#router'
import { add } from './add.ts'
import { apiCommand } from './api-command.ts'
import { hooksModule, writeAppTypes, writeRouteTypes } from './app-types.ts'
import { build, channelFiles, checkBudgets } from './build.ts'
import { syncClients } from './clients.ts'
import { loadConfig } from './config.ts'
import { findCrates } from './crates.ts'
import { dev } from './dev.ts'
import { doctor, info } from './doctor.ts'
import { appEnv, writeEnvTypes } from './env.ts'
import { HELP } from './help.ts'
import { i18nCommand } from './i18n/command.ts'
import { localeTypes } from './i18n/index.ts'
import { tauriIcons } from './icons.ts'
import { jobFiles } from './jobs-build.ts'
import { jobsCommand } from './jobs-command.ts'
import { migrateTypedRoutes } from './migrate.ts'
import { generatePreviews } from './og.ts'
import { migrateOnePackage } from './one-package.ts'
import { writePluginTypes } from './plugins.ts'
import { prerenderPages } from './prerender.ts'
import { preview } from './preview.ts'
import { checkRenderOptions, storeObjectNote } from './render-options.ts'
import { formatRouteReport, routeReport } from './routes.ts'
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
import { readCargo, writeAppSbom } from './sbom.ts'
import { serverlessHost } from './workers.ts'

const PKG: unknown = await Bun.file(join(import.meta.dir, '..', '..', 'package.json')).json()
const VERSION: string = field(PKG, 'version') ?? '0.0.0'

/** A string field of a JSON object, if it is one. */
function field(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v: unknown = Reflect.get(value, key)
  return typeof v === 'string' ? v : undefined
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

export async function run(args: string[]): Promise<void> {
  const [command] = args
  const root = resolve(flag(args, '--root') ?? process.cwd())
  // Bun read the `.env` files of the folder the command was started in: with `--root` the app's are elsewhere.
  const env = appEnv(root, process.cwd(), process.env)
  if (env) {
    for (const name of env.remove) delete process.env[name]
    Object.assign(process.env, env.set)
  }
  const portArg = flag(args, '--port')
  const port = portArg ? Number(portArg) : undefined
  const strict = args.includes('--strict-port')
  const overrides = { runtime: flag(args, '--runtime') }
  // Deploy-time route lists, as a built server takes them: they narrow what `backend.routes` serves.
  const include = flag(args, '--include')
  const exclude = flag(args, '--exclude')
  if (include) process.env[ENV_ROUTES_INCLUDE] = include
  if (exclude) process.env[ENV_ROUTES_EXCLUDE] = exclude
  // Read by the Cloudflare adapter, under the name Cloudflare's own tools use.
  const cfEnv = flag(args, '--cf-env')
  if (cfEnv) process.env.CLOUDFLARE_ENV = cfEnv

  if (!command || command === '-h' || command === '--help') {
    console.log(`fyrqo ${VERSION}\n\n${HELP}`)
    return
  }
  if (command === '-v' || command === '--version') {
    console.log(VERSION)
    return
  }
  if (command === 'dev') return dev(root, port, strict, overrides)
  if (command === 'info') {
    for (const l of await info(root, VERSION)) console.log(l)
    return
  }
  if (command === 'doctor') {
    const found = await doctor(root, VERSION)
    for (const f of found)
      console.log(`${f.level === 'error' ? '✗' : '!'} ${f.message}\n    fix: ${f.fix}`)
    if (found.length === 0) console.log('✓ nothing to fix')
    if (found.some((f) => f.level === 'error')) process.exitCode = 1
    return
  }
  if (command === 'api') {
    // Documents are named as typed: relative to where the command runs, like any file argument.
    const r = await apiCommand(args.slice(1), process.cwd())
    if (r.code === 2) console.error(r.out)
    else console.log(r.out)
    process.exitCode = r.code
    return
  }
  if (command === 'sync') {
    const config = await loadConfig(root, 'dev', overrides)
    const crates = findCrates(root, config.backend.crate)
    // Files are named as the app sees them: relative to its root, in its work folder.
    const shown = (...path: string[]): string =>
      relative(root, join(config.workDir, ...path))
        .split(sep)
        .join('/')
    writeAppTypes(
      config.workDir,
      {
        hooksFile: hooksModule(config.hooksFile),
        data: config.app.data,
      },
      Object.keys(config.app.api?.security ?? {}),
    )
    writePluginTypes(config.workDir, root, config.plugins)
    if (config.plugins.length > 0)
      console.log(
        `  ${shown('types', 'plugins.d.ts')}: ${config.plugins.length} plugin${config.plugins.length === 1 ? '' : 's'}`,
      )
    if (config.routes.types) {
      const r = await writeRouteTypes(config.workDir, config.routesDir, {
        channels: channelFiles(config.channelsDir),
        rust: crates.length > 0,
        apiBase: config.api.base,
        jobs: jobFiles(config),
        hooksFile: config.hooksFile,
      })
      console.log(
        `  ${shown('types', 'routes.d.ts')}: ${r.routes} route${r.routes === 1 ? '' : 's'}`,
      )
      if (crates.length) console.log(`  ${shown('rust', 'routes.rs')}: for fyrqo::routes!()`)
    }
    writeRustTypes(config.workDir, crates)
    // `import.meta.env.FYRQO_PUBLIC_X`: the public variables the config declares.
    writeEnvTypes(config.workDir, config.env)
    const declared = Object.keys(config.env.public).length
    if (declared > 0)
      console.log(
        `  ${shown('types', 'env.d.ts')}: ${declared} public variable${declared === 1 ? '' : 's'}`,
      )
    if (config.i18n) {
      // `ctx.locale` and `Locale`: the configured locales.
      mkdirSync(join(config.workDir, 'types'), { recursive: true })
      writeFileSync(join(config.workDir, 'types', 'i18n.d.ts'), localeTypes(config.i18n))
      console.log(`  ${shown('types', 'i18n.d.ts')}: ${config.i18n.locales.length} locales`)
    }
    const n = crates.reduce((a, c) => a + c.exports.length, 0)
    console.log(
      `  ${shown('types', 'rust.d.ts')}: ${n} Rust function${n === 1 ? '' : 's'} from ${crates.length} crate${crates.length === 1 ? '' : 's'}`,
    )
    // The only command that fetches a client's document: builds read the copy it keeps.
    for (const c of await syncClients(config, { offline: false })) {
      if (c.warning) console.warn(`  clients.${c.name}: ${c.warning}`)
      if (c.operations > 0 || !c.warning)
        console.log(`  ${shown('types', 'clients', `${c.name}.d.ts`)}: ${c.operations} operations`)
    }
    await config.adapter?.types?.({
      root,
      srcDir: config.srcDir,
      workDir: config.workDir,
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
    const changed = await migrateTypedRoutes(root, config.routesDir)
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
          !['--root', '--port', '--runtime', '--include', '--exclude', '--cf-env'].includes(
            all[i - 1] ?? '',
          ),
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
    const configured = config.adapter?.name === 'fyrqo/tauri'
    console.log(`
${configured ? '' : "  Add the target to fyrqo.config.ts:  adapter: tauri()  (from 'fyrqo/tauri')\n"}  Then: bun run build, and bunx @tauri-apps/cli dev (or build; android init / ios init for mobile).
${config.icon ? '' : "  Icons: set icon: 'src/icon.svg' in fyrqo.config.ts (a placeholder was written); every build updates them.\n"}`)
    return
  }
  if (command === 'routes') {
    const config = await loadConfig(root, 'production', overrides)
    const lists = config.backend.routes
    console.log(
      formatRouteReport(
        await routeReport(config.routesDir, lists, config.api.base, config.app.rules),
        lists,
      ),
    )
    return
  }
  if (command === 'jobs') {
    const config = await loadConfig(root, 'production', overrides)
    return jobsCommand(config, args.slice(1))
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
    const isStatic = adapter.name === 'fyrqo/adapters/static'
    const { routes } = (await import(`${result.serverEntry}?check=${Date.now()}`)) as {
      routes: RouteDef[]
    }
    const serverless = serverlessHost(config)
    checkRenderOptions(
      routes,
      { ...(serverless ? { serverless } : {}), static: isStatic },
      (m) => console.warn(`  ${m}`),
      config.app.rules,
    )
    const storeNote = storeObjectNote(config.app.cache)
    if (storeNote) console.warn(`  ${storeNote}`)
    // The Rust binary prerenders its own pages; adapter-static prerenders every page itself.
    const native = rust ? await buildRust(config, log) : undefined
    const prerendered = native
      ? native.prerendered
      : isStatic
        ? []
        : await prerenderPages(result.serverEntry, result.clientDir, log)
    const og = config.og
    const previews = og
      ? async (dir: string, paths: string[]) => {
          await generatePreviews({
            root,
            workDir: config.workDir,
            clientDir: dir,
            paths,
            options: og,
            log,
          })
        }
      : undefined
    if (previews && prerendered.length > 0) await previews(result.clientDir, prerendered)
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
      workDir: config.workDir,
      clientDir: result.clientDir,
      srcDir: config.srcDir,
      assetsPrefix: config.assetsPrefix,
      ...(config.app.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
      serverEntry: result.serverEntry,
      prerendered,
      headers: result.fileHeaders,
      immutable: {
        prefix: config.server.static?.immutablePrefix ?? config.assetsPrefix,
        cacheControl: config.server.static?.immutableCacheControl ?? CACHE_IMMUTABLE,
      },
      ...(icon ? { icons: { tauri: (dir: string) => tauriIcons(icon, dir, root) } } : {}),
      ...(previews ? { previews } : {}),
      backend: { runtime: config.backend.runtime },
      images: {
        loader: config.images.loader,
        widths: config.images.widths,
        quality: config.images.quality.loader,
        remote: config.images.remote,
      },
      log,
    })
    if (config.sbom || args.includes('--sbom')) {
      const file = join(config.outDir, SBOM_FILE)
      const client = writeAppSbom({
        root,
        file,
        clientInputs: result.clientInputs,
        ...(native
          ? { rust: { binary: native.binary, ...readCargo(cargoBin(), native.manifest) } }
          : {}),
        fyrqoVersion: VERSION,
      })
      log(`sbom → ${relative(root, file)} (browser build: ${client.join(', ') || 'no packages'})`)
    }
    console.log(`  done in ${Math.round(performance.now() - started)} ms\n`)
    return
  }
  console.error(`Unknown command "${command}".\n`)
  console.log(`fyrqo ${VERSION}\n\n${HELP}`)
  process.exitCode = 1
}
