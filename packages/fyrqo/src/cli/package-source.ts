/** The TypeScript that an npm package ships, by the path an app imports it with. Reads files and runs none. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { isRecord } from '#config/guards'

const DECLARATIONS = /\.d\.[cm]?ts$/
const CODE = /\.[cm]?[jt]sx?$/
export const isSource = (file: string): boolean =>
  /\.[cm]?tsx?$/.test(file) && !DECLARATIONS.test(file)

export interface PackageSource {
  /** The source file by subpath: `.` for the package itself, `./math` for `pkg/math`. */
  entries: Map<string, string>
  /** The first subpath with code and no TypeScript source of it. */
  without?: string
}

/** Every file a condition of `exports` names, in the order they are written. */
function leaves(target: unknown): string[] {
  if (typeof target === 'string') return [target]
  if (Array.isArray(target)) return target.flatMap(leaves)
  return isRecord(target) ? Object.values(target).flatMap(leaves) : []
}

const isFile = (file: string): boolean => existsSync(file) && statSync(file).isFile()

/** The files that a pattern (`./src/*.ts`) names, each with the text its `*` stands for. */
function matching(dir: string, pattern: string): { file: string; star: string }[] {
  const [before = '', after = ''] = pattern.replace(/^\.\//, '').split('*')
  return [...new Bun.Glob(`${before}**/*`).scanSync({ cwd: dir })]
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.length > before.length + after.length && file.startsWith(before))
    .filter((file) => file.endsWith(after) && isSource(file))
    .sort()
    .map((file) => ({ file, star: file.slice(before.length, file.length - after.length) }))
}

/** What the manifest of a package names: by `exports`, or by `source`, `module` and `main` without one. */
function named(json: Record<string, unknown>): [string, string[]][] {
  const { exports, source, module, main } = json
  const own = leaves([source, module, main])
  if (exports === undefined || exports === null) return [['.', own.length ? own : ['./index.js']]]
  const paths = isRecord(exports) && Object.keys(exports).some((key) => key.startsWith('.'))
  const all: [string, unknown][] = paths ? Object.entries(exports) : [['.', exports]]
  return all.map(([path, target]) => [
    path,
    path === '.' ? [...leaves(target), ...leaves(source)] : leaves(target),
  ])
}

/**
 * The TypeScript that `file` was made from, by the source map beside it. A map of several sources is one of a bundle:
 * which of them the file stands for, it does not say.
 */
function mappedSource(dir: string, file: string): string | undefined {
  const map = join(dir, `${file}.map`)
  if (!isFile(map)) return undefined
  let json: unknown
  try {
    json = JSON.parse(readFileSync(map, 'utf8'))
  } catch {
    return undefined
  }
  if (!isRecord(json) || !Array.isArray(json.sources) || json.sources.length !== 1) return undefined
  const [source]: unknown[] = json.sources
  if (typeof source !== 'string' || !isSource(source)) return undefined
  const root = typeof json.sourceRoot === 'string' ? json.sourceRoot : ''
  const found = resolve(dirname(map), root, source)
  // A map is written by whoever made the package: it names no file outside of it.
  return !relative(dir, found).startsWith('..') && isFile(found) ? found : undefined
}

/** The TypeScript source of the package in `dir`. */
export function packageSource(dir: string): PackageSource {
  const json: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const entries = new Map<string, string>()
  let without: string | undefined
  for (const [path, files] of isRecord(json) ? named(json) : []) {
    // A style sheet, JSON or type declarations: nothing to compile. A file without an ending is JavaScript.
    const code = files.filter((f) => !DECLARATIONS.test(f) && (CODE.test(f) || !/\.\w+$/.test(f)))
    if (code.length === 0) continue
    const sources = code.filter(isSource)
    if (path.includes('*')) {
      const found = code.flatMap((pattern) => matching(dir, pattern))
      for (const { file, star } of found) {
        // `"./lang/*": "./src/lang/*"`: the app writes the ending, and that of JavaScript.
        const written = star.replace(/\.([cm]?)ts(x?)$/, '.$1js$2')
        const key = path.replaceAll('*', () => written)
        if (!entries.has(key)) entries.set(key, join(dir, file))
      }
      if (found.length === 0) without ??= path
      continue
    }
    const file =
      sources.map((f) => join(dir, f)).find(isFile) ??
      code.map((f) => mappedSource(dir, f)).find((f) => f !== undefined)
    if (file) entries.set(path, file)
    else without ??= path
  }
  return { entries, ...(without === undefined ? {} : { without }) }
}

/** The TypeScript file that `./x.js`, `./x.ts` or `./x` names next to `base`, as TypeScript finds it. */
export function sourceFile(base: string): string | undefined {
  const stem = base.replace(/\.([cm]?)jsx?$/, '')
  const kind = /\.([cm])jsx?$/.exec(base)?.[1] ?? ''
  const tried = isSource(base)
    ? [base]
    : [`${stem}.${kind}ts`, `${stem}.tsx`, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]
  return tried.find(isFile)
}
