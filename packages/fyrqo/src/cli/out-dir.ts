import { existsSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { type Kept, physicalPath, within } from '#adapters/utils/paths'
import { SQLITE_PATH } from '#config/defaults'
import { META } from '#data/fs-files'
import { crateDirs } from './app-crates.ts'
import type { ResolvedConfig } from './config.ts'

/** The parts of the config that say where the app's own files are. */
export type InputDirs = Pick<
  ResolvedConfig,
  | 'root'
  | 'srcDir'
  | 'publicDir'
  | 'workDir'
  | 'routesDir'
  | 'channelsDir'
  | 'hooksFile'
  | 'serverOnly'
  | 'backend'
  | 'i18n'
  | 'app'
>

/** The config file's name in the project root. */
export const CONFIG_FILE = 'fyrqo.config.ts'
/** Which npm packages compile for a target, as `fyrqo packages` writes it. */
export const PACKAGES_FILE = 'fyrqo.packages.json'

/** Configs under another extension, such as `fyrqo.config.js`: nothing reads them. */
export const otherConfigs = (root: string): string[] =>
  [...new Bun.Glob('fyrqo.config.{js,mjs,cjs,mts,cts,tsx,jsx}').scanSync({ cwd: root })].sort()

/** Where a server that is started in `dir` keeps the app's data. */
function dataOf({ app: { data } }: InputDirs, dir: string): string[] {
  const stores = [data?.kv, data?.db, data?.files, ...Object.values({ ...data?.kvs, ...data?.dbs })]
  return stores.flatMap((store) =>
    store && 'path' in store && typeof store.path === 'string' && store.path !== SQLITE_PATH
      ? [resolve(dir, store.path)]
      : [],
  )
}

/**
 * What the build reads besides `srcDir`, `publicDir` and `workDir`, and the data the app keeps: an output folder
 * that held one of these would delete it. Most sit in the sources by default; each is named on its own because a
 * configured path or a symlink can put it anywhere.
 */
function inputs(config: InputDirs): Kept[] {
  const { root } = config
  const at = (path: string): string => relative(root, path)
  const named = (name: string, path: string): Kept => ({ name: `${name} "${at(path)}"`, path })
  return [
    named('routesDir', config.routesDir),
    named('channelsDir', config.channelsDir),
    ...['.ts', '.tsx'].map((ext) => named('hooksFile', config.hooksFile + ext)),
    ...config.serverOnly.dirs.map((dir) => named('serverOnly.dirs', dir)),
    ...crateDirs(root, config.backend.crate).map((dir) => named('the Rust crate', dir)),
    ...(config.i18n ? [named('the translations in', config.i18n.dir)] : []),
    ...dataOf(config, root).map((path) => named('the data in', path)),
    { name: `the config file ${CONFIG_FILE}`, path: join(root, CONFIG_FILE) },
    { name: 'node_modules', path: join(root, 'node_modules') },
  ]
}

/**
 * The build replaces everything in `outDir`: refuses one that would take the project with it (the root, a
 * folder above it), the app's sources, public files or anything else the build reads. Every path is compared by
 * where it really is, so a symlink on the way (a linked parent folder, linked sources) changes nothing.
 * `given` is for the build itself, whose folder may be a caller's or a dev session's rather than the config
 * file's: one inside `workDir` is then a folder of Fyrqo's own, wherever `workDir` is. The config file's `outDir`
 * stays out of `workDir` altogether.
 */
export function checkOutDir(config: InputDirs, outDir: string, given = false): void {
  const { root } = config
  const shown = relative(root, outDir) || '.'
  const real = physicalPath(outDir)
  const fail = (why: string): never => {
    const really = real === outDir ? '' : ` (it is really ${real})`
    throw new Error(
      `[fyrqo] outDir "${shown}" ${why}: the build replaces all of it${really}. Use a folder of its own, like "dist".`,
    )
  }
  if (within(real, physicalPath(root))) fail('is the project folder or contains it')
  const work = physicalPath(config.workDir)
  const own = given && real !== work && within(work, real)
  for (const name of ['srcDir', 'publicDir', 'workDir'] as const) {
    const dir = physicalPath(config[name])
    // Inside the sources it would be read as sources, and its files are the app's; a folder in `workDir` is the
    // exception (a dev session, with `workDir` in the sources).
    if (within(real, dir) || (!own && within(dir, real)))
      fail(`overlaps ${name} "${relative(root, config[name])}"`)
  }
  for (const kept of inputs(config))
    if (existsSync(kept.path) && within(real, physicalPath(kept.path)))
      fail(`contains ${kept.name}`)
}

/** Refuses to replace the data of a server that was started in `outDir`. */
export function checkNoData(config: InputDirs, outDir: string): void {
  const { root } = config
  const real = physicalPath(outDir)
  // A database is a file. The folder of `data.files` can have the name of one that the build writes.
  const isData = (path: string): boolean =>
    existsSync(path) && (statSync(path).isFile() || existsSync(join(path, META)))
  for (const path of dataOf(config, outDir))
    if (isData(path) && within(real, physicalPath(path)))
      throw new Error(
        `[fyrqo] ${relative(root, path)} is the data of a server that was started in ${relative(root, outDir)}, and a build replaces all of that folder. Move it out, then start the server in the app's folder, or write an absolute path in \`data\`.`,
      )
}
