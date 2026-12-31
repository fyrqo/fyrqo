/**
 * The TypeScript project of each service (`.fyrqo/services/<name>/tsconfig.json`), and what it sees of the services it
 * can call: their declarations, by a project reference (RFC 0055).
 */
import { existsSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { TSCONFIG, WORKER_ENTRY } from '#config/defaults'
import { CLIENT_TSCONFIG, SERVICES_WORK_DIR } from '#config/defaults-services'
import { realPath, writeIfChanged } from '#config/fs'
import type { ScanResult } from '#router/scan'
import { hooksModule } from './app-types.ts'
import type { ResolvedConfig } from './config.ts'
import { appCompiler, nearestTsconfig, writeDeclarations } from './service-declarations.ts'
import { ownerOf, type ServiceOwnership, within } from './services.ts'

const relativeTo =
  (dir: string) =>
  (file: string): string =>
    relative(dir, file).replaceAll('\\', '/')

const servicesFile = (app: ResolvedConfig): string => join(app.workDir, 'types', 'services.d.ts')

/** The files of a service's project, from its work folder. */
function filesOf(app: ResolvedConfig, target: ResolvedConfig): string[] {
  const rel = relativeTo(target.workDir)
  const include = ['types/**/*.d.ts', rel(servicesFile(app))]
  if (target.service?.entry) include.push(rel(target.service.entry))
  for (const dir of [target.routesDir, target.channelsDir, target.jobsDir])
    include.push(`${rel(dir)}/**/*`)
  const hooks = hooksModule(target.hooksFile)
  if (hooks) include.push(rel(hooks))
  if (target.srcDir) include.push(rel(join(target.srcDir, WORKER_ENTRY)))
  return include
}

/** The services with a routes folder of their own. Two that share one are one program, where nothing is another's. */
function apart(owners: readonly ServiceOwnership[]): string[] {
  const folders = owners.map(({ name, dirs: [routes = ''] }) => ({ name, routes }))
  return folders
    .filter(({ name, routes }) =>
      folders.every(
        (other) =>
          other.name === name || !(within(routes, other.routes) || within(other.routes, routes)),
      ),
    )
    .map(({ name }) => name)
}

/**
 * Writes the project of each of `services`, and the declarations of those that others can call. Gives back a line for
 * each endpoint whose callers have to read its source. `retry`: also try those again that had none the last time.
 */
export async function writeProjects(
  app: ResolvedConfig,
  services: readonly { target: ResolvedConfig; scan: ScanResult }[],
  owners: readonly ServiceOwnership[],
  retry: boolean,
): Promise<string[]> {
  const base = join(app.root, TSCONFIG)
  if (!existsSync(base)) return []
  const tsc = appCompiler(app.root)
  const callable = tsc ? apart(owners) : []
  const projectOf = (name: string) => join(app.workDir, SERVICES_WORK_DIR, name, CLIENT_TSCONFIG)
  const written = new Set(services.map(({ target }) => target.service?.name))
  for (const { target } of services) {
    const rel = relativeTo(target.workDir)
    const references = callable
      .filter((name) => name !== target.service?.name)
      // One that this run does not write may never have been written.
      .filter((name) => written.has(name) || existsSync(projectOf(name)))
      .map((name) => ({ path: rel(projectOf(name)) }))
    writeIfChanged(
      join(target.workDir, TSCONFIG),
      `${JSON.stringify(
        {
          extends: rel(base),
          compilerOptions: { noEmit: true },
          files: [],
          include: filesOf(app, target),
          exclude: [],
          ...(references.length > 0 ? { references } : {}),
        },
        null,
        2,
      )}\n`,
    )
  }
  const notes: string[] = []
  // After the projects: a tsconfig of the app's own may extend the generated one.
  for (const { target, scan } of services) {
    const name = target.service?.name ?? ''
    if (!tsc || !callable.includes(name)) {
      rmSync(projectOf(name), { force: true })
      continue
    }
    const left = await writeDeclarations(
      {
        root: app.root,
        workDir: target.workDir,
        endpoints: scan.routes.flatMap(({ endpoint }) => endpoint ?? []),
        include: filesOf(app, target),
        tsconfig: nearestTsconfig(target.routesDir, app.root) ?? base,
        shared: [servicesFile(app)],
        owns: (file) => ownerOf(owners, realPath(file)) === name,
      },
      tsc,
      retry,
    )
    for (const { file, why } of left)
      notes.push(
        `${name}: ${relative(app.root, file)} has no declaration that other services can read (${why}), so they check the source of the endpoints that need it`,
      )
  }
  return notes
}
