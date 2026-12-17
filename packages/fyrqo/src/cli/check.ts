import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseSync } from 'oxc-parser'
import { compile, routeFileId, routeIdIssues } from '#compiler'
import { scanRoutes } from '#router/scan'
import { loadConfig } from './config.ts'
import { doctor, type Finding } from './doctor.ts'
import { checkPortable } from './rust.ts'

/** Use route ids and island detection from the compiler without writing a build. */
export async function projectCheck(root: string, version: string, files?: string[]) {
  const issues: Finding[] = await doctor(root, version, { bun: Bun.version, redact: true })
  const islands: { file: string; names: string[] }[] = []
  const result = { issues, islands }
  if (issues.some((i) => i.level === 'error')) return result
  const config = await loadConfig(root, 'dev')
  try {
    await scanRoutes(config.routesDir, { apiBase: config.api.base, routes: config.backend.routes })
  } catch (e) {
    issues.push({
      level: 'error',
      message: e instanceof Error ? e.message : 'Invalid routes',
      fix: 'Check the route tree',
    })
  }
  const glob = new Bun.Glob('**/*.{ts,tsx}')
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
        ? compile(source, file, { mode: 'ssr', id, ...(routeFile ? { routeFile } : {}) })
        : undefined
      if (output?.islands.length) islands.push({ file: id, names: output.islands })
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
  if (await checkPortable(config, process.env, true))
    issues.push({
      level: 'error',
      message: 'Server code is not portable to Rust',
      fix: 'Run fyrqo build for compiler diagnostics',
    })
  return result
}

/** List the app's routes without evaluating the route modules. */
export async function projectRoutes(root: string, path?: string) {
  const config = await loadConfig(root, 'dev')
  const scan = await scanRoutes(config.routesDir, {
    apiBase: config.api.base,
    routes: config.backend.routes,
  })
  const local = (file: string) => relative(root, file).split('\\').join('/')
  return scan.routes
    .filter((r) => !path || r.id === path || r.pattern === path)
    .map((r) => ({
      id: r.id,
      pattern: r.pattern,
      page: r.page && local(r.page),
      endpoint: r.endpoint && local(r.endpoint),
      layouts: r.layouts.map(local),
    }))
}
