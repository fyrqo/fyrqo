import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import {
  BODY_LIMIT,
  DEV_PORT,
  ENV_ROUTES_EXCLUDE,
  ENV_ROUTES_INCLUDE,
  WORKSPACE_TYPES,
} from '#config/defaults'
import { SERVICE_PARALLEL } from '#config/defaults-services'
import { FEATURE_PACKAGES } from '#config/packages'
import { deployLists } from '#config/paths'
import { writeAdapterTypes } from './adapter-types.ts'
import { add, equivalents } from './add.ts'
import { apiCommand } from './api-command.ts'
import { hooksModule, writeAppTypes, writeRouteTypes } from './app-types.ts'
import { writeBindingTypes } from './bindings.ts'
import { channelFiles } from './build.ts'
import { buildApp, buildServices } from './build-command.ts'
import { reportMode } from './build-report.ts'
import { oldBun } from './bun-version.ts'
import { syncClients } from './clients.ts'
import { colour } from './colour.ts'
import { loadConfig } from './config.ts'
import { findCrates } from './crates.ts'
import { EXTRAS } from './create-options.ts'
import { dev } from './dev.ts'
import { doctor, info, projectInfo } from './doctor.ts'
import { syncDuo } from './duo-types.ts'
import { writeElementTypes } from './element-types.ts'
import { appEnv, type CommandEnv, envNote, ownEnv, startEnv, writeEnvTypes } from './env.ts'
import { appNames } from './forms.ts'
import { HELP, helpOf } from './help.ts'
import { i18nCommand } from './i18n/command.ts'
import { localeTypes } from './i18n/index.ts'
import { tauriIcons } from './icons.ts'
import { jobsCommand } from './jobs-command.ts'
import { migrateTypedRoutes } from './migrate.ts'
import { dataForTypes } from './native-data.ts'
import { migrateOnePackage } from './one-package.ts'
import { checkOptions, optionsOf, pathsOption, VALUE_FLAGS } from './options.ts'
import { PACKAGES_FILE } from './out-dir.ts'
import { writePluginTypes } from './plugins.ts'
import { preview } from './preview.ts'
import { findingText } from './project-needs.ts'
import { configGates } from './render-options.ts'
import { resourceArgs } from './resource-options.ts'
import { routeTypeSources } from './route-type-sources.ts'
import { formatRouteReport, routeReport } from './routes.ts'
import { cargoBin, fyrqoDep, localCrates, writeRustTypes } from './rust.ts'
import { rustApiFiles } from './rust-api.ts'
import { loadServices, writeServicesTypes } from './service-run.ts'
import { chooseApps } from './services.ts'
import { startCommand } from './start.ts'
import { typeGenerators } from './type-generators.ts'
import { warnOnce } from './warn-once.ts'
import { serverlessHost } from './workers.ts'

const PKG: unknown = await Bun.file(join(import.meta.dir, '..', '..', 'package.json')).json()
const VERSION: string = field(PKG, 'version') ?? '0.0.0'

/** A string field of a JSON object, if it is one. */
function field(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const v: unknown = Reflect.get(value, key)
  return typeof v === 'string' ? v : undefined
}

/** The arguments that are neither flags nor their values: `fyrqo build billing search` names two services. */
export function positionals(args: readonly string[]): string[] {
  return args.filter((a, i) => !a.startsWith('-') && !VALUE_FLAGS.has(args[i - 1] ?? ''))
}

/** The commands that work on the app as production runs it. The others see it as `fyrqo dev` does. */
const PRODUCTION = new Set([
  'build',
  'preview',
  'start',
  'deploy',
  'config',
  'resources',
  'routes',
  'jobs',
])

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : args.find((s) => s.startsWith(`${name}=`))?.slice(name.length + 1)
}

/** Brings `fyrqo.packages.json` up to date, in an app that has one. */
async function refreshPackages(root: string): Promise<void> {
  if (!existsSync(join(root, PACKAGES_FILE))) return
  const { updatePackages } = await import('./package-list.ts')
  if (updatePackages(root, VERSION)) console.log(`  ${PACKAGES_FILE} updated`)
}

/**
 * Runs a command. `enter`: what brings the process into the app's folder before the app's code runs, as a server does.
 * There `data/app.db` is the same file, wherever the command was started.
 */
export async function run(argv: string[], enter: (root: string) => void = () => {}): Promise<void> {
  const [command] = argv
  const end = argv.indexOf('--')
  // `fyrqo start` hands what follows `--` on to the server.
  const args = command === 'start' && end >= 0 ? argv.slice(0, end) : argv
  // Help must precede scaffolding, environment overrides, config evaluation and port selection.
  if (
    !command ||
    argv.some((arg, i) => (end < 0 || i < end) && (arg === '--help' || arg === '-h'))
  ) {
    const name = command === 'g' ? 'generate' : (command ?? '')
    console.log(`fyrqo ${VERSION}\n\n${helpOf(name, optionsOf(name))}`)
    return
  }
  if (command === '-v' || command === '--version') {
    console.log(VERSION)
    return
  }
  checkOptions(argv)
  // `doctor` and `check` list it with what else they find.
  const old = command === 'doctor' || command === 'check' ? undefined : oldBun(Bun.version)
  if (old) console.warn(`  ${colour('yellow', `${old.message}: run \`${old.fix}\``)}`)
  const root = resolve(flag(args, '--root') ?? process.cwd())
  const requested = positionals(args.slice(1))
  const scaffold =
    command === 'add' &&
    !args.includes('--npm') &&
    !args.includes('-d') &&
    !args.includes('--dev') &&
    ['service', 'contracts', 'adapter', 'api', ...EXTRAS].some((key) => key === requested[0])
  if (command === 'translator') {
    const { translatorCommand } = await import('./translator/command.ts')
    return translatorCommand(args.slice(1))
  }
  if (command === 'init' || command === 'generate' || command === 'g' || scaffold) {
    const { projectCommand } = await import('./project.ts')
    return projectCommand(command, args.slice(1), root)
  }
  // Bun has read `.env` files already: of the folder the command was started in, and for `NODE_ENV` as it was.
  const commandEnv: CommandEnv = {
    root,
    cwd: process.cwd(),
    env: { ...process.env },
    started: startEnv(),
    flags: process.execArgv,
    mode: PRODUCTION.has(command) ? 'production' : 'development',
  }
  const env = appEnv(commandEnv)
  for (const name of env.remove) delete process.env[name]
  Object.assign(process.env, env.set)
  const portArg = flag(args, '--port')
  const port = portArg ? Number(portArg) : undefined
  const strict = args.includes('--strict-port')
  const include = pathsOption(args, '--include')
  const exclude = pathsOption(args, '--exclude')
  const overrides = {
    // A build holds what the lists serve. Everywhere else they narrow what is served, as on a built server.
    ...(command === 'build' ? { routes: deployLists(include, exclude) } : {}),
    runtime: flag(args, '--runtime'),
    system: flag(args, '--system'),
    hosts: flag(args, '--allow-host')?.split(','),
    ...(['dev', 'build', 'preview', 'start', 'resources', 'deploy', 'config'].includes(
      command ?? '',
    )
      ? { resources: resourceArgs(args.slice(1)) }
      : {}),
  }
  if (include && !overrides.routes) process.env[ENV_ROUTES_INCLUDE] = include
  if (exclude && !overrides.routes) process.env[ENV_ROUTES_EXCLUDE] = exclude
  // Read by the Cloudflare adapter, under the name Cloudflare's own tools use.
  const cfEnv = flag(args, '--cf-env')
  if (cfEnv) process.env.CLOUDFLARE_ENV = cfEnv

  if (command === 'deploy') {
    const { deployCommand } = await import('./deploy/command.ts')
    const options = appArguments(args.slice(2))
    if (args.includes('--all')) options.flags.push('--all')
    return deployCommand(root, args[1] ?? 'plan', options, overrides)
  }
  if (command === 'config' || command === 'resources') {
    const { inspectCommand } = await import('./config-view.ts')
    const { names } = appArguments(args.slice(command === 'config' ? 2 : 1))
    return inspectCommand(
      root,
      command === 'config' ? (args[1] ?? 'show') : command,
      names,
      overrides,
      args.includes('--json'),
    )
  }
  if (command === 'dev' || command === 'preview' || command === 'build' || command === 'start') {
    const selection = appArguments(args.slice(1))
    const { names: given, parallel, all } = selection
    if (command === 'start') {
      enter(root)
      return startCommand(root, given, selection.flags, argv.slice(args.length))
    }
    // Under resource limits the build runs again in a process of its own, which gets these values as its environment.
    if (command === 'build' && !process.env.FYRQO_TRANSIENT_SCOPE) console.log(`  ${envNote(env)}`)
    if (overrides.resources && Object.keys(overrides.resources).length) {
      const { runLimited } = await import('./resource-host.ts')
      if (await runLimited(root, overrides.resources, args)) return
    }
    const stage = command === 'build' ? 'production' : command
    if (command === 'build') console.log('  loading build configuration…')
    const single = given.length === 1 ? given[0] : undefined
    const config = await loadConfig(
      root,
      stage,
      overrides,
      command === 'build' ? undefined : single,
    )
    if (command !== 'dev') enter(root)
    const chosen = given.length || all ? given : chooseApps(config.services, config.defaultService)
    if (!chosen) return
    const names = appNames(config.services, chosen)
    if (command === 'build') {
      await refreshPackages(root)
      const options = {
        sbom: args.includes('--sbom'),
        version: VERSION,
        report: reportMode(args),
        parallel,
      }
      if (!Object.keys(config.services).length) return buildApp(config, options)
      return buildServices(root, overrides, names, options)
    }
    const service = names.length === 1 ? names[0] : undefined
    const host = flag(args, '--host')
    if (
      (host !== undefined && (!host || host.startsWith('-') || /[\s\\/@?#]/.test(host))) ||
      (args.includes('--host') && !host)
    )
      throw new Error('--host needs a hostname or IP address')
    return (command === 'dev' ? dev : preview)(root, port, strict, overrides, service, {
      host,
      names,
      parallel,
      ...(single === service ? { config } : {}),
    })
  }
  if (command === 'packages') {
    const { packagesCommand } = await import('./package-list.ts')
    const config = await loadConfig(root, 'dev', overrides)
    const ok = packagesCommand(root, VERSION, {
      names: requested,
      target: flag(args, '--target'),
      check: args.includes('--check'),
      equivalents: equivalents(config),
      log: (m) => console.log(m),
    })
    if (!ok) process.exitCode = 1
    return
  }
  if (command === 'mcp') {
    const { mcp } = await import('./mcp.ts')
    return mcp(root, VERSION)
  }
  if (command === 'check') {
    if (args.includes('--targets')) {
      const [{ projectTargets }, { allNotes }] = await Promise.all([
        import('./target-check.ts'),
        import('./dev-targets.ts'),
      ])
      const found = await projectTargets(root)
      if (args.includes('--json')) console.log(JSON.stringify(found))
      else
        for (const { name, notes } of found) for (const l of allNotes(name, notes)) console.log(l)
      return
    }
    const { projectCheck } = await import('./check.ts')
    const result = await projectCheck(root, VERSION)
    if (args.includes('--json')) console.log(JSON.stringify(result))
    else {
      for (const issue of result.issues)
        console.log([issue.level, issue.message, issue.fix].join('  '))
      console.log(`Island modules: ${result.islands.length}`)
    }
    if (result.issues.some((i) => i.level === 'error')) process.exitCode = 1
    return
  }
  if (command === 'info') {
    if (args.includes('--json')) {
      console.log(JSON.stringify(await projectInfo(root, VERSION)))
      return
    }
    for (const l of await info(root, VERSION)) console.log(l)
    return
  }
  if (command === 'doctor') {
    const json = args.includes('--json')
    const found = await doctor(root, VERSION, { bun: Bun.version, redact: json })
    if (json) {
      console.log(JSON.stringify({ issues: found }))
      if (found.some((f) => f.level === 'error')) process.exitCode = 1
      return
    }
    for (const f of found) console.log(findingText(f))
    if (found.length === 0) console.log('✓ nothing to fix')
    if (found.some((f) => f.level === 'error')) process.exitCode = 1
    return
  }
  if (command === 'api') {
    // Documents are named as typed: relative to where the command runs, like any file argument.
    const r = await apiCommand(args.slice(1), args[1] === 'verify' ? root : process.cwd())
    if (r.code === 2) console.error(r.out)
    else console.log(r.out)
    process.exitCode = r.code
    return
  }
  if (command === 'sync') {
    const { app: config, services } = await loadServices(root, 'dev', overrides)
    const workspace = config.types?.workspace ?? WORKSPACE_TYPES
    if (args.includes('--workspace')) {
      if (!workspace) return
      await typeGenerators()(config)
      const { syncWorkspace } = await import('./workspace.ts')
      return syncWorkspace(root, ownEnv(commandEnv))
    }
    if (args.includes('--workspace-member') && !workspace) return
    await typeGenerators()(config)
    // Files are named as the app sees them: relative to its root, in its work folder.
    const shown = (...path: string[]): string =>
      relative(root, join(config.workDir, ...path))
        .split(sep)
        .join('/')
    await writeAdapterTypes(
      [config, ...services],
      (m) => console.log(`  ${m}`),
      (m) => {
        console.error(m)
        process.exitCode = 1
      },
    )
    if (services.length) {
      const r = await writeServicesTypes(config, services, true, true)
      console.log(
        `  ${shown('types', 'services.d.ts')}: ${Object.keys(config.services).join(', ')} (${r.routes} route${r.routes === 1 ? '' : 's'})`,
      )
      for (const note of r.notes) console.log(`  ${note}`)
    } else {
      const crates = findCrates(root, config.backend.crate)
      writeElementTypes(config)
      writeAppTypes(
        config.workDir,
        {
          hooksFile: hooksModule(config.hooksFile),
          data: dataForTypes(config),
        },
        Object.keys(config.app.api?.security ?? {}),
        config.api.document !== undefined,
      )
      writeBindingTypes(config)
      writePluginTypes(config.workDir, root, config.plugins)
      if (config.plugins.length > 0)
        console.log(
          `  ${shown('types', 'plugins.d.ts')}: ${config.plugins.length} plugin${config.plugins.length === 1 ? '' : 's'}`,
        )
      if (config.routes.types) {
        const sources = routeTypeSources(config, crates)
        const r = await writeRouteTypes(config.workDir, config.routesDir, sources)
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
      const n = crates.reduce((a, c) => a + c.exports.length, 0)
      console.log(
        `  ${shown('types', 'rust.d.ts')}: ${n} Rust function${n === 1 ? '' : 's'} from ${crates.length} crate${crates.length === 1 ? '' : 's'}`,
      )
    }
    const duo = await syncDuo(config, services, (m) => console.warn(`  ${m}`))
    if (duo > 0)
      console.log(`  ${shown('types', 'duo.d.ts')}: ${duo} Duoryn module${duo === 1 ? '' : 's'}`)
    if (config.i18n) {
      // `ctx.locale` and `Locale`: the configured locales.
      mkdirSync(join(config.workDir, 'types'), { recursive: true })
      writeFileSync(join(config.workDir, 'types', 'i18n.d.ts'), localeTypes(config.i18n))
      console.log(`  ${shown('types', 'i18n.d.ts')}: ${config.i18n.locales.length} locales`)
    }
    // The only command that fetches a client's document: builds read the copy it keeps.
    for (const c of await syncClients(config, { offline: false })) {
      if (c.warning) console.warn(`  clients.${c.name}: ${c.warning}`)
      if (c.operations > 0 || !c.warning)
        console.log(
          `  ${shown('types', 'clients', `${c.name}.d.ts`)}: ${c.operations} operations${c.unsent}`,
        )
    }
    return
  }
  if (command === 'i18n') {
    const { projectTarget } = await import('./project.ts')
    const config = await projectTarget(root, flag(args, '--service'))
    await i18nCommand(config, args.slice(1), (m) =>
      console.log(args.includes('--json') ? m : `  ${m}`),
    )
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
    if (
      args.some(
        (arg) =>
          arg.startsWith('-') && !['--npm', '--dev', '-d', '--root', '--runtime'].includes(arg),
      )
    )
      throw new Error(
        'Use --dry-run and --no-install with one project feature or add adapter <name>',
      )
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
      npm: args.includes('--npm'),
      dev: args.includes('-d') || args.includes('--dev'),
      cargo: cargoBin(),
      fyrqoDep: fyrqoDep('fyrqo', localCrates(config.rust.fyrqo)),
    })
    await refreshPackages(root)
    return
  }
  if (command === 'tauri') {
    if (args[1] !== 'init')
      throw new Error('Usage: fyrqo tauri init [--identifier com.example.app]')
    const requested = flag(args, '--service') ?? positionals(args.slice(2))[0]
    const { app, services } = await loadServices(
      root,
      'dev',
      overrides,
      requested ? [requested] : [],
    )
    const candidates = services.filter((s) => s.adapter?.name === 'fyrqo/tauri')
    const config = services.length ? (candidates.length === 1 ? candidates[0] : undefined) : app
    if (!config)
      throw new Error('Choose a single Tauri service with fyrqo tauri init --service <name>.')
    const options: unknown = config.adapter && Reflect.get(config.adapter, 'options')
    const tauriDir =
      field(options, 'tauriDir') ?? relative(root, join(config.service?.dir ?? root, 'src-tauri'))
    const dir = field(options, 'dir')
    // The target is part of fyrqo; only the app's client code needs @tauri-apps/api.
    const init = await import('#targets/tauri/init')
    const pkg = (await Bun.file(join(root, 'package.json'))
      .json()
      .catch(() => ({}))) as {
      name?: string
    }
    const name = config.service?.name ?? pkg.name ?? basename(root)
    const local = localCrates(config.rust.fyrqo)
    const written = init.tauriInit({
      root,
      name,
      identifier:
        flag(args, '--identifier') ?? `com.example.${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      runtime: config.backend.runtime === 'rust' ? 'rust' : 'ts',
      outDir: config.outDir,
      tauriDir,
      ...(dir ? { dir } : {}),
      ...(config.service ? { service: config.service.name } : {}),
      devUrl: `http://localhost:${port ?? config.service?.port ?? config.port ?? DEV_PORT}`,
      crates: findCrates(root, config.backend.crate, 'host'),
      fyrqoDep: fyrqoDep('fyrqo', local),
      fyrqoTauriDep: fyrqoDep('fyrqo-tauri', local),
    })
    if (config.icon) written.push(...(await tauriIcons(config.icon, join(root, tauriDir), root)))
    for (const f of [...new Set(written)]) console.log(`  + ${f}`)
    const configured = config.adapter?.name === 'fyrqo/tauri'
    console.log(`
${configured ? '' : "  Add the target to fyrqo.config.ts:  adapter: tauri()  (from 'fyrqo/tauri')\n"}  Then: bun run build, and bunx @tauri-apps/cli dev (or build; android init / ios init for mobile).
${config.icon ? '' : "  Icons: set icon: 'src/icon.svg' in fyrqo.config.ts (a placeholder was written); every build updates them.\n"}`)
    return
  }
  if (command === 'routes') {
    const app = await loadConfig(root, 'production', overrides)
    const { names: named } = appArguments(args.slice(1))
    const names = named.length > 0 ? appNames(app.services, named) : Object.keys(app.services)
    // Without services, the app's routes; with them, each service's, under its name.
    for (const name of names.length > 0 ? names : [undefined]) {
      const config = name ? await loadConfig(root, 'production', overrides, name) : app
      const lists = config.backend.routes
      if (name) console.log(`\n  ${name}:`)
      console.log(
        formatRouteReport(
          await routeReport(
            config.routesDir,
            lists,
            config.api.base,
            config.app.rules,
            rustApiFiles(config, undefined, (message) => warnOnce(root, message)),
            {
              ...configGates(config),
              hooks: hooksModule(config.hooksFile),
              channels: channelFiles(config.channelsDir).map((c) => c.name),
            },
          ),
          lists,
          serverlessHost(config) ? undefined : (config.server.limits?.bodyBytes ?? BODY_LIMIT),
        ),
      )
    }
    return
  }
  if (command === 'jobs') {
    // It reads and changes the queue of this environment: say which one that is.
    console.log(`  ${envNote(env)}`)
    const config = await loadConfig(root, 'production', overrides)
    enter(root)
    return jobsCommand(config, args.slice(1))
  }
  console.error(`Unknown command "${command}".\n`)
  console.log(`fyrqo ${VERSION}\n\n${HELP}`)
  process.exitCode = 1
}

/** Shared CLI selection. A bare --parallel selects all apps unless a subset was named. */
export function appArguments(args: string[]) {
  let parallel = 1,
    all = false
  const picked: string[] = [],
    flags: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (arg === '--parallel' || arg.startsWith('--parallel=')) {
      const amount = arg.includes('=')
        ? arg.slice('--parallel='.length)
        : /^-?\d+$/.test(args[i + 1] ?? '')
          ? args[++i]
          : undefined
      parallel = amount === undefined ? SERVICE_PARALLEL : Number(amount)
      if (!Number.isSafeInteger(parallel) || parallel < 1)
        throw new Error('--parallel needs a positive whole number')
    } else if (arg === '--all') all = true
    else if (arg === '--service' || arg.startsWith('--service=')) {
      const name = arg === '--service' ? args[++i] : arg.slice('--service='.length)
      if (!name || name.startsWith('-')) throw new Error('--service needs a name')
      picked.push(name)
    } else if (!arg.startsWith('-')) picked.push(arg)
    else {
      flags.push(arg)
      if (VALUE_FLAGS.has(arg) && i + 1 < args.length) flags.push(args[++i] ?? '')
    }
  }
  if (all && picked.length) throw new Error('Choose a list of app names or --all.')
  const names = [...new Set(picked)]
  return {
    names,
    parallel,
    all: all || args.some((a) => a === '--parallel' || a.startsWith('--parallel=')),
    flags,
  }
}
