import { existsSync, type FSWatcher, readFileSync, realpathSync, watch } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { appCrates } from './app-crates.ts'
import { type ConfigOverrides, loadConfig, type ResolvedConfig } from './config.ts'
import type { ImportGraph } from './css-split.ts'
import type { DevChange } from './dev-client.ts'
import { importClosure } from './fresh.ts'
import { CONFIG_FILE } from './out-dir.ts'

/** Follow configuration imports only on startup and config changes. A normal source edit never scans them. */
export class DevConfig {
  files = new Set<string>()

  constructor(
    private root: string,
    private overrides: ConfigOverrides,
    private service?: string,
  ) {}

  async read(initial?: ResolvedConfig): Promise<ResolvedConfig> {
    const files = new Set<string>()
    const prepare = (file: string) => {
      for (const dep of importClosure(file, this.root, true)) {
        if (files.has(dep)) continue
        files.add(dep)
        // Keep the running app's references. Invalidate only local modules in the next config graph.
        if (!initial) delete require.cache[dep]
      }
      return file
    }
    try {
      if (initial) {
        prepare(join(this.root, CONFIG_FILE))
        if (initial.service?.entry) prepare(initial.service.entry)
      }
      const config =
        initial ?? (await loadConfig(this.root, 'dev', this.overrides, this.service, prepare))
      this.files = files
      return config
    } catch (e) {
      // A syntax error can appear just after the config started importing a new file.
      for (const file of files) this.files.add(file)
      throw e
    }
  }
}

/**
 * Whether a change the watcher of `dir` reports is the app's. A file in `workDir` is Fyrqo's own:
 * each build writes there, so when the folder is inside a watched one (`workDir: 'src/generated'`)
 * rebuilding for it would never end.
 */
export function isAppChange(workDir: string, dir: string, file: string | null): boolean {
  if (!file) return true
  const inWork = relative(workDir, join(dir, file))
  return inWork.startsWith('..') || isAbsolute(inWork)
}

export const inside = (root: string, file: string): boolean => {
  const rel = relative(root, file)
  return rel === '' || !(rel.startsWith('..') || isAbsolute(rel))
}

/**
 * The files a build read that the dev server's folder watchers do not cover, by folder: a linked package
 * (`file:`, `link:`, a workspace), content imported from outside `src/`. Installed packages are left out:
 * they change only with an install.
 */
export function inputWatches(
  inputs: readonly string[],
  roots: readonly string[],
): Map<string, Set<string>> {
  const real = (f: string): string | null => {
    try {
      return realpathSync(f)
    } catch {
      return null
    }
  }
  const covered = roots.flatMap((r) => real(r) ?? [])
  const out = new Map<string, Set<string>>()
  for (const input of inputs) {
    const file = real(input)
    if (!file || file.split(sep).includes('node_modules')) continue
    if (covered.some((r) => inside(r, file))) continue
    const dir = dirname(file)
    const names = out.get(dir) ?? new Set<string>()
    names.add(basename(file))
    out.set(dir, names)
  }
  return out
}

/**
 * What open pages do after a rebuild for `files`: swap the stylesheets when only CSS changed, otherwise
 * update the page in place (islands whose code is the same keep their state). A config change reloads.
 */
export function changeKind(
  files: readonly (string | null)[],
  startFile?: string,
  dependencies?: ReadonlySet<string>,
): DevChange {
  if (files.some((f) => f !== null && /(^|[\\/])fyrqo\.config\.[jt]s$/.test(f))) return 'reload'
  if (dependencies && files.some((f) => f !== null && dependencies.has(f))) return 'reload'
  // A service's start file is its config.
  if (startFile !== undefined && files.includes(startFile)) return 'reload'
  if (files.length > 0 && files.every((f) => f?.endsWith('.css'))) return 'css'
  return 'update'
}

/** `fyrqo/store`, as the bundler resolves it. */
const STORE_MODULE = join(import.meta.dir, 'store.ts')

const definesStore = (file: string): boolean => {
  try {
    return /\bdefineStore\s*[<(]/.test(readFileSync(file, 'utf8'))
  } catch {
    return false
  }
}

/**
 * Whether an edit of `files` changes what a store does: one of them defines a store, or such a module imports it. An
 * open page goes on with the store it has, its old functions and fields, whatever its islands import now.
 */
export function changesStores(files: readonly (string | null)[], graph: ImportGraph): boolean {
  const seen = new Set<string>()
  const reaches = (file: string): boolean => {
    if (files.includes(file)) return true
    if (seen.has(file)) return false
    seen.add(file)
    return !!graph.get(file)?.some(reaches)
  }
  for (const [file, imports] of graph)
    if (imports.includes(STORE_MODULE) && definesStore(file) && reaches(file)) return true
  return false
}

export type Schedule = (file: string | null) => void

/**
 * What the last build had of the files that change. The system can tell of one save twice, and later than the build that
 * had it: a file with the same content is no change, so nothing is built and no open page asks for itself again.
 */
export class BuiltFiles {
  private readonly had = new Map<string, number | bigint | undefined>()

  private static contentOf(file: string): number | bigint | undefined {
    try {
      return Bun.hash(readFileSync(file))
    } catch {
      return undefined
    }
  }

  /** Before a build reads them: one that changes while it runs differs from what is noted here. */
  note(files: Iterable<string | null>): void {
    for (const file of files) if (file !== null) this.had.set(file, BuiltFiles.contentOf(file))
  }

  /** Whether the last build had `file` as it is now. */
  has(file: string | null): boolean {
    const had = file === null ? undefined : this.had.get(file)
    return file !== null && had !== undefined && had === BuiltFiles.contentOf(file)
  }
}

/** Watch the nearest existing parent too. Replacing a directory can leave a watcher on its old inode. */
function watchRoot(dir: string, workDir: string, schedule: Schedule): () => void {
  let parent: FSWatcher | undefined
  let contents: FSWatcher | undefined
  let closed = false
  function connect() {
    parent?.close()
    contents?.close()
    let target = dir
    while (!existsSync(dirname(target)) && target !== dirname(target)) target = dirname(target)
    try {
      parent = watch(dirname(target), (_event, file) => {
        if (closed || file !== basename(target)) return
        connect()
        schedule(null)
      })
    } catch {
      // An ancestor may be inaccessible even though the source itself is readable.
    }
    try {
      contents = watch(dir, { recursive: true }, (_event, file) => {
        if (!closed && isAppChange(workDir, dir, file)) schedule(file ? join(dir, file) : null)
      })
    } catch {
      // The parent watcher will reconnect when the directory appears.
    }
  }
  connect()
  return () => {
    closed = true
    parent?.close()
    contents?.close()
  }
}

/** The folders of the app's crates, also of those that only help the others: a change in them is one in the app. */
function crateFolders({ root, backend }: ResolvedConfig): string[] {
  try {
    const crates = appCrates(root, backend.crate)
    return crates.filter(({ name }) => name).map(({ dir }) => dir)
  } catch {
    // A manifest with a mistake: the build shows it, and goes on once it is corrected.
    return [resolve(root, backend.crate)]
  }
}

/** A config reload can move the roots, including the service's Rust workspace. */
export function watchSources(
  config: ResolvedConfig,
  schedule: Schedule,
  rustChanged: () => void,
): () => void {
  const watchers: FSWatcher[] = []
  const roots = new Set([config.srcDir, config.publicDir])
  if (config.i18n && !inside(config.srcDir, config.i18n.dir)) roots.add(config.i18n.dir)
  const closeRoots = [...roots].map((dir) => watchRoot(dir, config.workDir, schedule))
  for (const dir of crateFolders(config)) {
    try {
      watchers.push(
        watch(dir, { recursive: true }, (_event, file) => {
          if (file && /(\.rs|Cargo\.toml)$/.test(file) && !file.startsWith('target')) {
            rustChanged()
            schedule(join(dir, file))
          }
        }),
      )
    } catch {
      // Not watchable: changes need a restart.
    }
  }
  return () => {
    for (const close of closeRoots) close()
    for (const watcher of watchers) watcher.close()
  }
}
