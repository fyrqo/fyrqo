import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { JS_EXTENSIONS, STRICT_OPTIONS, TSCONFIG } from '#config/defaults'

export interface TypeScriptOptions {
  /** The tsconfig to check, relative to the root. Default `tsconfig.json`. */
  tsconfig?: string
  /** Require strict compiler options. Default `true`. */
  strict?: boolean
  /** Options that must be `true`. Default `strict` and `exactOptionalPropertyTypes`. */
  require?: string[]
}

/** Parses JSON with comments and trailing commas (tsconfig files). */
export function parseJsonc(text: string): unknown {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (inString) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

/** The file that `extends` names in the tsconfig `file`: a path, or a package's. A package's name alone is its tsconfig. */
function presetFile(base: string, file: string): string {
  if (isAbsolute(base) || base.startsWith('.')) return resolve(dirname(file), base)
  const from = createRequire(file)
  try {
    return from.resolve(base)
  } catch {
    return from.resolve(`${base}/${TSCONFIG}`)
  }
}

/**
 * The effective `compilerOptions` of a tsconfig, following `extends` (paths and packages). As TypeScript keeps them,
 * `baseUrl` is absolute, and `pathsBasePath` is the folder of the file that sets `paths`.
 * `chain` holds the files being followed down to this one, not every file read: two presets may
 * share a base, and only a file that leads back to itself is a cycle.
 */
export function compilerOptions(file: string, chain = new Set<string>()): Record<string, unknown> {
  if (chain.has(file)) throw new Error(`[fyrqo] tsconfig extends itself: ${file}`)
  chain.add(file)
  const json = parseJsonc(readFileSync(file, 'utf8')) as {
    extends?: string | string[]
    compilerOptions?: Record<string, unknown>
  }
  const bases =
    json.extends === undefined ? [] : Array.isArray(json.extends) ? json.extends : [json.extends]
  let merged: Record<string, unknown> = {}
  for (const base of bases) {
    let path = presetFile(base, file)
    if (!path.endsWith('.json') && !existsSync(path)) path += '.json'
    merged = { ...merged, ...compilerOptions(path, chain) }
  }
  chain.delete(file)
  const own = json.compilerOptions
  return {
    ...merged,
    ...own,
    ...(typeof own?.baseUrl === 'string' ? { baseUrl: resolve(dirname(file), own.baseUrl) } : {}),
    ...(own?.paths ? { pathsBasePath: dirname(file) } : {}),
  }
}

/** The strict options a project has to set and does not. */
export const strictOptions = (
  options: Record<string, unknown>,
  checks: TypeScriptOptions = {},
): string[] =>
  checks.strict === false
    ? []
    : (checks.require ?? [...STRICT_OPTIONS]).filter((name) => options[name] !== true)

function walk(dir: string, found: string[], skip?: string): void {
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const path = join(dir, e.name)
    // Fyrqo's own files (`workDir`), whatever the folder is called: a build writes JavaScript there.
    if (path === skip) continue
    if (e.isDirectory()) walk(path, found, skip)
    else if ((JS_EXTENSIONS as readonly string[]).some((x) => e.name.endsWith(x))) found.push(path)
  }
}

/**
 * Fyrqo apps are TypeScript (and Rust): plain JavaScript sources are refused and the tsconfig
 * must be strict. Returns the problems, one per line; empty when everything is fine. `workDir`
 * (resolved) is not the app's sources, also when it is a folder of `srcDir`.
 */
export function checkSources(
  root: string,
  srcDir: string,
  options: TypeScriptOptions = {},
  workDir?: string,
): string[] {
  const problems: string[] = []
  const js: string[] = []
  walk(srcDir, js, workDir)
  for (const f of js)
    problems.push(
      `${relative(root, f)}: plain JavaScript is not supported; rename it to .ts or .tsx`,
    )
  if (options.strict === false) return problems
  const file = join(root, options.tsconfig ?? TSCONFIG)
  if (!existsSync(file)) {
    problems.push(`${relative(root, file)} is missing: Fyrqo apps need a strict tsconfig`)
    return problems
  }
  const opts = compilerOptions(file)
  for (const name of strictOptions(opts, options))
    problems.push(`${relative(root, file)}: set "compilerOptions.${name}": true`)
  for (const name of ['noImplicitAny', 'strictNullChecks'])
    if (opts[name] === false)
      problems.push(`${relative(root, file)}: "${name}": false is not allowed`)
  return problems
}

/** Throws with every problem `checkSources` finds. */
export function assertSources(
  root: string,
  srcDir: string,
  options: TypeScriptOptions = {},
  workDir?: string,
): void {
  const problems = checkSources(root, srcDir, options, workDir)
  if (problems.length) throw new Error(`[fyrqo] TypeScript only:\n  ${problems.join('\n  ')}`)
}
