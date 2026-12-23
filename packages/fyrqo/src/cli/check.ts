import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { compile, routeFileId, routeIdIssues } from '#compiler'
import { scanRoutes } from '#router/scan'
import type { ResolvedConfig } from './config.ts'
import { doctor, type Finding } from './doctor.ts'
import { appModules, type HooksFound, hookIssues, reactiveModules } from './reactive-modules.ts'
import { withoutComponent } from './route-components.ts'
import { checkPortable } from './rust.ts'
import { rustApiFiles } from './rust-api.ts'
import { loadServices } from './service-run.ts'

async function targets(root: string) {
  const { app, services } = await loadServices(root, 'dev')
  return services.length ? services : [app]
}

interface IslandFile {
  file: string
  names: string[]
}

/** Use route ids and island detection from the compiler without writing a build. */
export async function projectCheck(root: string, version: string, files?: string[]) {
  const issues: Finding[] = await doctor(root, version, { bun: Bun.version, redact: true })
  const islands: IslandFile[] = []
  const result = { issues, islands }
  if (issues.some((i) => i.level === 'error')) return result
  try {
    for (const config of await targets(root)) {
      await checkTarget(root, config, issues, islands, files)
    }
  } catch {
    issues.push({
      level: 'error',
      message: 'Could not check the project configuration',
      fix: 'Run fyrqo doctor and check the service entries locally',
    })
  }
  return result
}

async function checkTarget(
  root: string,
  config: ResolvedConfig,
  issues: Finding[],
  islands: IslandFile[],
  files?: string[],
) {
  const warn = (message: string) =>
    issues.push({ level: 'warning', message, fix: 'Check the route tree' })
  try {
    const scan = await scanRoutes(config.routesDir, {
      apiBase: config.api.base,
      routes: config.backend.routes,
      endpoints: rustApiFiles(config, undefined, warn),
    })
    for (const message of withoutComponent(scan, root))
      issues.push({ level: 'error', message, fix: 'Export the component' })
  } catch (e) {
    issues.push({
      level: 'error',
      message: e instanceof Error ? e.message : 'Invalid routes',
      fix: 'Check the route tree',
    })
    return
  }
  const hooks: HooksFound = { uses: [], passing: [], files: appModules(), root }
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
      if (path.endsWith('.d.ts') || (files && !files.includes(id))) continue
      const routeFile = routeFileId(config.routesDir, file)
      if (!routeFile && !file.endsWith('.tsx')) continue
      try {
        const source = readFileSync(file, 'utf8')
        const output = file.endsWith('.tsx')
          ? compile(source, file, {
              mode: 'ssr',
              id,
              reactive,
              ...(routeFile ? { routeFile } : {}),
            })
          : undefined
        if (output?.islands.length) islands.push({ file: id, names: output.islands })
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
