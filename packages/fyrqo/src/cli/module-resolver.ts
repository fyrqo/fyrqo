/**
 * The file an import leads to, for the compiler's questions about imported hooks (`./reactive-modules.ts`). The
 * bundler resolves what it bundles. This answers while a module compiles, on Bun and on Node (`fyrqo/vite`), from the
 * disk as it is: `Bun.resolveSync` remembers the folders it read, so in dev it misses a new file behind a tsconfig path.
 */
import { readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { TSCONFIG } from '#config/defaults'
import { realPath } from '#config/fs'
import { isRecord } from '#config/guards'
import { packageName } from './packages.ts'
import { compilerOptions } from './sources.ts'

export interface ResolverOptions {
  /** What `/src/x.ts` is relative to (Vite's `root`). */
  root?: string
  /** Vite's `resolve.alias`, as its config resolves it. */
  alias?: readonly { find: string | RegExp; replacement: string }[] | undefined
}

/** What an import may leave out, in the order Bun tries it. */
const EXTENSIONS = ['.tsx', '.jsx', '.mts', '.ts', '.mjs', '.js', '.cts', '.cjs']
/** Conditions of a package's `exports`: a hook matters where it runs in the browser. */
const BROWSER = new Set(['browser', 'import', 'module', 'default'])
const SERVER = new Set(['bun', 'node', 'import', 'module', 'default'])

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}

/**
 * The file at `path` as an import writes it: whole, `.js` for a `.ts`, or without its extension. Its real path, as the
 * bundler names it: what it imports is found from there.
 */
function fileAt(path: string): string | undefined {
  const typed = path.replace(/\.([cm]?)js(x?)$/, '.$1ts$2')
  const named = typed === path ? [path] : [path, typed, `${typed}x`]
  const file = [...named, ...EXTENSIONS.map((e) => path + e)].find(isFile)
  return file && realPath(file)
}

/** The entry for `key` in a map with `*` patterns (`paths`, `exports`, `imports`): exact, else the longest start. */
function entryFor(
  map: Record<string, unknown>,
  key: string,
): { value: unknown; star: string } | undefined {
  if (Object.hasOwn(map, key)) return { value: map[key], star: '' }
  let found: { value: unknown; star: string } | undefined
  let longest = -1
  for (const [pattern, value] of Object.entries(map)) {
    const at = pattern.indexOf('*')
    const end = pattern.slice(at + 1)
    if (at <= longest || key.length < at + end.length) continue
    if (!key.startsWith(pattern.slice(0, at)) || !key.endsWith(end)) continue
    longest = at
    found = { value, star: key.slice(at, key.length - end.length) }
  }
  return found
}

/** A path of such a map, with what `*` stood for. (`$` in a file name means nothing here, as it would to `replace`.) */
const fill = (path: string, star: string): string => path.split('*').join(star)

/** The path a package's map gives under these conditions: the first that applies, in the map's order. */
function pick(value: unknown, conditions: ReadonlySet<string>): string | undefined {
  if (typeof value === 'string') return value
  const inner: unknown[] = Array.isArray(value)
    ? value
    : isRecord(value)
      ? Object.keys(value).flatMap((name) => (conditions.has(name) ? [value[name]] : []))
      : []
  for (const v of inner) {
    const path = pick(v, conditions)
    if (path !== undefined) return path
  }
  return undefined
}

/** The first answer `at` gives for `dir` or a folder above it. */
function upward<T>(dir: string, at: (dir: string) => T | undefined): T | undefined {
  const found = at(dir)
  return found !== undefined || dirname(dir) === dir ? found : upward(dirname(dir), at)
}

/** `get`, called once for each key. */
export function once<T>(get: (key: string) => T): (key: string) => T {
  const known = new Map<string, { value: T }>()
  return (key) => {
    let entry = known.get(key)
    if (!entry) {
      entry = { value: get(key) }
      known.set(key, entry)
    }
    return entry.value
  }
}

/** Finds the file that `source` means in the folder `from`. One per build: it reads each `package.json` once. */
export function moduleResolver(
  options: ResolverOptions = {},
): (source: string, from: string) => string | undefined {
  const manifest = once((dir): Record<string, unknown> | undefined => {
    try {
      const json: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      return isRecord(json) ? json : undefined
    } catch {
      return undefined
    }
  })
  const tsconfig = once((dir): Record<string, unknown> | undefined => {
    const file = join(dir, TSCONFIG)
    if (!isFile(file)) return undefined
    try {
      return compilerOptions(file)
    } catch {
      return {}
    }
  })

  /** The module at `path`: a file, or what the `package.json` of a folder names, or the folder's index. */
  const moduleAt = (path: string): string | undefined => {
    const file = fileAt(path)
    if (file) return file
    const { browser, module, main } = manifest(path) ?? {}
    const entry = [browser, module, main].find((v) => typeof v === 'string') ?? '.'
    return (
      fileAt(join(path, entry)) ?? fileAt(join(path, entry, 'index')) ?? fileAt(join(path, 'index'))
    )
  }
  const mapped = (home: string, map: unknown, key: string): string | undefined => {
    const entry = isRecord(map) ? entryFor(map, key) : undefined
    const path = entry && (pick(entry.value, BROWSER) ?? pick(entry.value, SERVER))
    if (!entry || path === undefined) return undefined
    const to = fill(path, entry.star)
    return to.startsWith('.') ? moduleAt(join(home, to)) : inPackage(to, home)
  }
  const inPackage = (source: string, from: string): string | undefined => {
    const name = packageName(source)
    const home = upward(from, (dir) => {
      // A package that has `exports` can import itself by its name.
      const own = manifest(dir)
      if (own?.name === name && own.exports !== undefined) return dir
      const at = join(dir, 'node_modules', name)
      return manifest(at) && at
    })
    if (home === undefined) return undefined
    const path = `.${source.slice(name.length)}`
    const { exports } = manifest(home) ?? {}
    if (exports === undefined) return moduleAt(join(home, path))
    const paths = isRecord(exports) && Object.keys(exports).some((k) => k.startsWith('.'))
    return mapped(home, paths ? exports : { '.': exports }, path)
  }
  const byTsconfig = (source: string, from: string): string | undefined => {
    const { paths, baseUrl, pathsBasePath } = upward(from, tsconfig) ?? {}
    const base = baseUrl ?? pathsBasePath
    const entry = isRecord(paths) ? entryFor(paths, source) : undefined
    const targets: unknown[] = Array.isArray(entry?.value) ? entry.value : []
    for (const target of targets) {
      if (!entry || typeof target !== 'string' || typeof base !== 'string') continue
      const file = moduleAt(resolve(base, fill(target, entry.star)))
      if (file) return file
    }
    return typeof baseUrl === 'string' ? moduleAt(join(baseUrl, source)) : undefined
  }

  return (source, from) => {
    const alias = options.alias?.find(({ find }) =>
      typeof find === 'string' ? `${source}/`.startsWith(`${find}/`) : find.test(source),
    )
    const to = alias ? source.replace(alias.find, alias.replacement) : source
    if (/^\.\.?(?:\/|$)/.test(to)) return moduleAt(resolve(from, to))
    if (isAbsolute(to))
      return moduleAt(to) ?? (options.root ? moduleAt(join(options.root, to)) : undefined)
    if (to.startsWith('#')) {
      const home = upward(from, (dir) => manifest(dir) && dir)
      return home === undefined ? undefined : mapped(home, manifest(home)?.imports, to)
    }
    return byTsconfig(to, from) ?? inPackage(to, from)
  }
}
