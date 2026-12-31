import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { compile, routeFileId, routeIdIssues } from '#compiler'
import { type ScanResult, scanRoutes } from '#router/scan'
import type { ResolvedConfig } from './config.ts'
import { doctor, type Finding } from './doctor.ts'
import { syntaxError } from './module-exports.ts'
import { fileIssues } from './named-files.ts'
import { appModules, type HooksFound, hookIssues, reactiveModules } from './reactive-modules.ts'
import { checkPortable } from './rust.ts'
import { rustApiFiles } from './rust-api.ts'
import { loadServices } from './service-run.ts'
import { untypedApps } from './untyped-apps.ts'

async function targets(root: string) {
  const { app, services } = await loadServices(root, 'dev')
  return services.length ? services : [app]
}

interface IslandFile {
  file: string
  names: string[]
}

/** `path` from the project's root, however it is given: from the root, with `./`, absolute, with `\\`. */
function fromRoot(root: string, path: string): string {
  const file = resolve(root, path.split('\\').join('/'))
  const own = relative(root, file)
  // An absolute path can go through a link to the project, or past one.
  const real = own.startsWith('..') && existsSync(file)
  return (real ? relative(realpathSync(root), realpathSync(file)) : own).split('\\').join('/')
}

/** The files a check is asked for, by their path from the root, and those it came to. */
interface Asked {
  files: ReadonlyMap<string, string>
  seen: Set<string>
}

/**
 * Use route ids and island detection from the compiler without writing a build. `files`: the compile errors, ids and
 * islands of these alone.
 */
export async function projectCheck(root: string, version: string, files: string[] = []) {
  const issues: Finding[] = await doctor(root, version, { bun: Bun.version, redact: true })
  const islands: IslandFile[] = []
  const result = { issues, islands }
  const asked: Asked | undefined = files.length
    ? { files: new Map(files.map((f) => [fromRoot(root, f), f])), seen: new Set() }
    : undefined
  let apps: ResolvedConfig[]
  try {
    apps = await targets(root)
  } catch {
    // `doctor` has said it where the config itself cannot be loaded.
    if (!issues.some((i) => i.level === 'error')) issues.push(NO_CONFIG)
    return result
  }
  try {
    const scanned: { target: ResolvedConfig; scan: ScanResult }[] = []
    for (const target of apps) {
      const scan = await checkTarget(root, target, issues, islands, asked)
      if (scan) scanned.push({ target, scan })
    }
    if (!asked) issues.push(...untypedApps(scanned))
  } catch {
    issues.push(NO_CONFIG)
  }
  for (const [file, given] of asked?.files ?? [])
    if (!asked?.seen.has(file))
      issues.push({
        level: 'warning',
        message: `Not a source file of this app, so not checked: ${given}`,
        fix: 'Give the path from the project root, such as src/components/Card.tsx',
      })
  return result
}

const NO_CONFIG: Finding = {
  level: 'error',
  message: 'Could not check the project configuration',
  fix: 'Run fyrqo doctor and check the service entries locally',
}

async function checkTarget(
  root: string,
  config: ResolvedConfig,
  issues: Finding[],
  islands: IslandFile[],
  asked: Asked | undefined,
): Promise<ScanResult | undefined> {
  let scan: ScanResult
  const warn = (message: string) =>
    issues.push({ level: 'warning', message, fix: 'Check the route tree' })
  try {
    scan = await scanRoutes(config.routesDir, {
      apiBase: config.api.base,
      routes: config.backend.routes,
      endpoints: rustApiFiles(config, undefined, warn),
    })
    for (const issue of fileIssues(config, scan))
      if (!issues.some((i) => i.message === issue.message))
        issues.push({ ...issue, fix: 'Change the file as the message says' })
  } catch (e) {
    issues.push({
      level: 'error',
      message: e instanceof Error ? e.message : 'Invalid routes',
      fix: 'Check the route tree',
    })
    return undefined
  }
  const hooks: HooksFound = { uses: [], islands: [], passing: [], files: appModules(), root }
  const reactive = reactiveModules(hooks.files)
  const glob = new Bun.Glob('**/*.{ts,tsx}')
  if (existsSync(config.srcDir))
    for (const path of glob.scanSync({
      cwd: config.srcDir,
      onlyFiles: true,
      followSymlinks: false,
    })) {
      const file = join(config.srcDir, path)
      const id = relative(root, file).split('\\').join('/')
      if (asked?.files.has(id)) asked.seen.add(id)
      if (path.endsWith('.d.ts') || (asked && !asked.files.has(id))) continue
      const routeFile = routeFileId(config.routesDir, file)
      try {
        const broken = file.endsWith('.tsx') ? undefined : syntaxError(file)
        if (broken) throw new Error(broken)
        if (!routeFile && !file.endsWith('.tsx')) continue
        const source = readFileSync(file, 'utf8')
        const output = file.endsWith('.tsx')
          ? compile(source, file, {
              mode: 'ssr',
              id,
              reactive,
              ...(routeFile ? { routeFile } : {}),
            })
          : undefined
        if (output?.islands.length) {
          const found = { file: id, names: output.islands }
          islands.push(found)
          hooks.islands.push(found)
        }
        for (const call of output?.hooks ?? []) hooks.uses.push({ file: id, ...call })
        if (routeFile && routeFile.kind !== 'server' && (!output || output.passesOn))
          hooks.passing.push(file)
        if (!routeFile || !config.routes.checkIds) continue
        const mismatches = output
          ? output.routeIdIssues
          : routeIdIssues(source, file, parseSync(file, source, { lang: 'ts' }).program, routeFile)
        for (const issue of mismatches ?? [])
          issues.push({
            level: config.routes.checkIds === 'warn' ? 'warning' : 'error',
            message: [id, issue.line, issue.column].join(':'),
            fix: issue.message,
          })
      } catch {
        issues.push({
          level: 'error',
          message: `Could not compile ${id}`,
          fix: 'Run fyrqo build for the source location',
        })
      }
    }
  for (const issue of hookIssues(hooks)) issues.push({ level: 'warning', ...issue })
  if (await checkPortable(config, process.env, true))
    issues.push({
      level: 'error',
      message: 'Server code is not portable to Rust',
      fix: 'Run fyrqo build for compiler diagnostics',
    })
  return scan
}

/** List the app's routes without evaluating the route modules. */
export async function projectRoutes(root: string, path?: string) {
  const routes = []
  for (const config of await targets(root)) {
    routes.push(...(await targetRoutes(root, config, path)))
  }
  return routes
}

async function targetRoutes(root: string, config: ResolvedConfig, path?: string) {
  const scan = await scanRoutes(config.routesDir, {
    endpoints: rustApiFiles(config),
    apiBase: config.api.base,
    routes: config.backend.routes,
  })
  const local = (file: string) => relative(root, file).split('\\').join('/')
  return scan.routes
    .filter((r) => !path || r.id === path || r.pattern === path)
    .map((r) => ({
      ...(config.service ? { service: config.service.name } : {}),
      id: r.id,
      pattern: r.pattern,
      page: r.page && local(r.page),
      endpoint: r.endpoint && local(r.endpoint),
      layouts: (r.ruleLayouts ?? r.layouts).map(local),
    }))
}
