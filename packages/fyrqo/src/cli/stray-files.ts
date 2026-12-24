/**
 * Files a step off the name or the place that Fyrqo reads: `+Layout.tsx`, `about/page.tsx`, `src/hooks.tsx`,
 * `src/jobs/nightly/clean.ts`. Without a word they would be left out, and one may hold the app's access check.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { ENDPOINT_METHODS } from '#router/rules'
import { ROUTE_FILE } from '#router/scan'
import type { ResolvedConfig } from './config.ts'
import { mayExport, mayHaveDefault } from './module-exports.ts'
import { moduleFiles } from './modules.ts'
import { CONFIG_FILE, otherConfigs } from './out-dir.ts'
import { ACCESS, type FileIssue, HOOK_NAMES, meant } from './route-checks.ts'

const CODE = '{ts,tsx,js,jsx,mts,cts,mjs,cjs}'
const EXTENSION = /\.[cm]?[jt]sx?$/
/** Declarations, tests and stories: files that nothing has to import. */
const ASIDE = /\.(?:d|test|spec|stories)\.\w+$/

/** The route files, and what other frameworks and people call them. */
const ROUTE_NAMES = ['page', 'layout', 'server', 'error', '404', 'loading']
const CALLED: Readonly<Record<string, string>> = {
  index: 'page',
  route: 'server',
  'not-found': '404',
  notfound: '404',
}

const slashes = (path: string): string => path.split('\\').join('/')
const filesIn = (dir: string, pattern: string): string[] =>
  existsSync(dir)
    ? [...new Bun.Glob(pattern).scanSync({ cwd: dir, followSymlinks: false })].map(slashes).sort()
    : []

/** What an import calls a module: `./parts/Card.tsx` → `Card`, and a folder's `index` by the folder. */
const called = (path: string): string =>
  basename(
    slashes(path)
      .replace(EXTENSION, '')
      .replace(/\/index$/, ''),
  )

/** What the app's modules import, by that name. */
function importedNames(config: Pick<ResolvedConfig, 'root' | 'srcDir'>): ReadonlySet<string> {
  const out = new Set<string>()
  const files = filesIn(config.srcDir, `**/*.${CODE}`).map((f) => join(config.srcDir, f))
  for (const file of [...files, join(config.root, CONFIG_FILE)]) {
    if (!existsSync(file) || file.includes('node_modules')) continue
    for (const [, from = ''] of readFileSync(file, 'utf8').matchAll(
      /\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g,
    ))
      out.add(called(from.startsWith('.') ? join(dirname(file), from) : from))
  }
  return out
}

type Config = Pick<
  ResolvedConfig,
  'root' | 'srcDir' | 'routesDir' | 'channelsDir' | 'jobsDir' | 'hooksFile'
>

/** What a file in the routes folder is meant to be, without a `+` or with one: `page`, `server`… */
function routeName(file: string): string | undefined {
  const [name = ''] = basename(file).replace(/^\+/, '').split('.')
  return CALLED[name.toLowerCase()] ?? meant(name, ROUTE_NAMES)
}

/** A file in the routes folder that is no route file, and what to do about it; nothing for one that has its use. */
function routeIssue(
  folder: string,
  file: string,
  shown: string,
  imported: () => ReadonlySet<string>,
): FileIssue | undefined {
  const path = join(folder, file)
  const level = mayExport(path, [...ACCESS, 'middleware']).length > 0 ? 'error' : 'warning'
  const name = routeName(file)
  const ext = /x$/.test(file) || name === 'page' || name === 'layout' ? 'tsx' : 'ts'
  if (basename(file).startsWith('+')) {
    const right = name
      ? `the name is +${name}.${name === 'server' ? 'ts' : ext}`
      : `a route file is ${ROUTE_NAMES.map((n) => `+${n}`).join(', ')}`
    return { level, message: `${shown} is not read: ${right}.` }
  }
  if (imported().has(called(path))) return undefined
  // What it exports says what it is for: a module that nothing imports and that is neither is none of ours.
  const answers = mayExport(path, ENDPOINT_METHODS).length > 0
  if (!answers && !mayHaveDefault(path)) return undefined
  const kind = answers ? 'server' : (name ?? 'page')
  const right = `+${kind}.${answers ? 'ts' : 'tsx'}`
  const own = name ? '' : basename(file).replace(EXTENSION, '')
  const at = slashes(join(dirname(shown), own, right))
  return {
    level,
    message: `${shown} is no route, and nothing imports it: a route's file is ${at}.`,
  }
}

/** `src/routes/users/:id`: read as it is written, where other frameworks have a parameter. */
const FOREIGN_PARAM = /^(?:[:$](\w+)|\{(\w+)\}|<(\w+)>)$/

function* routeStrays(config: Config, imported: () => ReadonlySet<string>): Generator<FileIssue> {
  const shown = (file: string): string =>
    slashes(relative(config.root, join(config.routesDir, file)))
  for (const file of filesIn(config.routesDir, `**/*.${CODE}`)) {
    if (ASIDE.test(file)) continue
    if (!ROUTE_FILE.test(file)) {
      const issue = routeIssue(config.routesDir, file, shown(file), imported)
      if (issue) yield issue
      continue
    }
    for (const part of file.split('/')) {
      const param = FOREIGN_PARAM.exec(part)?.slice(1).find(Boolean)
      if (!param) continue
      const message = `${shown(file)} answers the address "${part}" as it is written: the folder of a parameter is [${param}].`
      yield { level: 'warning', message }
    }
  }
}

/** The modules in the folder of the jobs or the channels that are neither one nor a part of one. */
function* moduleStrays(
  config: Config,
  dir: string,
  one: string,
  imported: () => ReadonlySet<string>,
): Generator<FileIssue> {
  const read = new Set(moduleFiles(dir).map((m) => basename(m.file)))
  for (const file of filesIn(dir, `**/*.${CODE}`)) {
    if (read.has(file) || ASIDE.test(file) || imported().has(called(join(dir, file)))) continue
    const folder = slashes(relative(config.root, dir))
    const right = file.replace(EXTENSION, '').replace(/[^\w-]+/g, '-')
    const message = `${folder}/${file} is no ${one}, and nothing imports it: a ${one} is a file in ${folder} itself, such as ${right}.ts.`
    yield { level: 'warning', message }
  }
}

/** The hooks of every request under another name: those of other frameworks, another extension, a folder. */
function* hookStrays(config: Config, imported: () => ReadonlySet<string>): Generator<FileIssue> {
  const folder = dirname(config.hooksFile)
  const name = basename(config.hooksFile)
  const others = name === 'middleware' ? [name] : [name, 'middleware']
  for (const own of others) {
    const patterns = [`${own}.${CODE}`, `${own}.server.${CODE}`, `${own}/index.${CODE}`]
    for (const file of patterns.flatMap((p) => filesIn(folder, p))) {
      if (file === `${name}.ts` || file === `${name}.js`) continue
      const path = join(folder, file)
      const names = own === 'middleware' ? [...HOOK_NAMES, 'middleware', 'default'] : HOOK_NAMES
      if (mayExport(path, names).length === 0 || imported().has(called(path))) continue
      const shown = (f: string): string => slashes(relative(config.root, join(folder, f)))
      const message = `${shown(file)} is not read, so nothing in it runs: the hooks of every request are in ${shown(`${name}.ts`)}.`
      yield { level: 'error', message }
    }
  }
}

/** What is a step off in the folders that Fyrqo reads by name. */
export function strayFiles(config: Config): FileIssue[] {
  let names: ReadonlySet<string> | undefined
  const imported = (): ReadonlySet<string> => {
    names ??= importedNames(config)
    return names
  }
  return [
    ...otherConfigs(config.root).map(
      (file): FileIssue => ({
        level: 'warning',
        message: `${file} is not read: the config is ${CONFIG_FILE}.`,
      }),
    ),
    ...hookStrays(config, imported),
    ...moduleStrays(config, config.channelsDir, 'channel', imported),
    ...moduleStrays(config, config.jobsDir, 'job', imported),
    ...routeStrays(config, imported),
  ]
}
