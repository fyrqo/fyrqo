/**
 * Which npm packages compile for a target (RFC 0046): a package does when it ships its TypeScript source, all of that
 * compiles by the target's rules, and so does every package it imports. The check reads packages and runs none.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, join, relative, sep } from 'node:path'
import {
  emitModule,
  exportedEnums,
  type ModuleScan,
  PortableError,
  scanModule,
} from '#compiler/rust'
import { packageSource, sourceFile } from './package-source.ts'
import { packageName } from './packages.ts'
import { readManifest, resolvePackage } from './sbom.ts'

/** The targets a package can be compiled for. */
export const PACKAGE_TARGETS = ['rust'] as const
export type PackageTarget = (typeof PACKAGE_TARGETS)[number]

/** `compiled`, or why the package stays JavaScript. */
export type Result = 'compiled' | { javascript: string }

/** A package stays JavaScript for this. */
class Stays extends Error {}

/** What the build reads from a module by its name and never compiles: a package could mean something else by it. */
const READ_BY_BUILD = ['docs', 'prerender', 'before', 'after']

const shown = (dir: string, file: string): string => relative(dir, file).split(sep).join('/')
const isRelative = (from: string): boolean => from.startsWith('.') || from.startsWith('/')

/** Checks packages for Rust. One checker remembers what it has found, so a shared dependency is read once. */
export function rustChecker(): (dir: string) => Result {
  const results = new Map<string, Result | 'running'>()
  const modules = new Map<string, ModuleScan>()
  const links = new Map<ModuleScan, Map<string, ModuleScan>>()

  /** The source file that `from` names in the package in `dir`, whose own packages have passed. */
  function packageFile(dir: string, file: string, from: string): string | undefined {
    const name = packageName(from)
    // Fyrqo's own functions and those of a JavaScript server have rules of their own.
    if (name === 'fyrqo' || /^(node|bun|rust|cloudflare):|^[#]/.test(from)) return undefined
    const own = readManifest(dir)?.name === name
    const at = own ? dir : resolvePackage(name, dirname(file))
    if (!at) {
      if (isBuiltin(name)) return undefined
      throw new Stays(`imports ${name}, which is not installed`)
    }
    if (!own && check(at) !== 'compiled') throw new Stays(`imports ${name}, which stays JavaScript`)
    const entry = packageSource(at).entries.get(`.${from.slice(name.length)}`)
    if (!entry) throw new Stays(`imports ${from}, which has no TypeScript source`)
    return realpathSync(entry)
  }

  /** Reads a module of the package in `dir` and all that it imports there. */
  function load(dir: string, file: string, own: Set<ModuleScan>): ModuleScan {
    const known = modules.get(file)
    if (known) {
      own.add(known)
      return known
    }
    // Named by the package, not by the folder of this machine.
    const id = `${readManifest(dir)?.name}/${shown(dir, file)}`
    const scan = scanModule(file, id, readFileSync(file, 'utf8'), 'module')
    modules.set(file, scan)
    own.add(scan)
    const linked = new Map<string, ModuleScan>()
    links.set(scan, linked)
    for (const { source: from, node } of scan.imports) {
      if (node.importKind === 'type') continue
      const target = isRelative(from)
        ? sourceFile(join(dirname(file), from))
        : packageFile(dir, file, from)
      if (!target) continue
      // Another package has passed by now, with all of its modules.
      const module = target.startsWith(dir + sep) ? load(dir, target, own) : modules.get(target)
      if (module) linked.set(from, module)
    }
    return scan
  }

  function compile(dir: string): void {
    const { entries, without } = packageSource(dir)
    if (without !== undefined)
      throw new Stays(
        without === '.' ? 'ships no TypeScript source' : `ships no TypeScript source of ${without}`,
      )
    if (entries.size === 0) throw new Stays('has no code to import')
    const own = new Set<ModuleScan>()
    for (const file of entries.values()) load(dir, realpathSync(file), own)
    for (const scan of own) {
      const [name] = exportedEnums(scan)
      if (name)
        throw new Stays(
          `${shown(dir, scan.file)} exports the enum \`${name}\`, which Rust can't import`,
        )
      const read = READ_BY_BUILD.find((name) => scan.exports.has(name))
      if (read)
        throw new Stays(
          `${shown(dir, scan.file)} exports \`${read}\`, a name the build reads itself`,
        )
      const browserOnly: string[] = []
      emitModule(scan, {
        resolve: (m, from) => links.get(m)?.get(from),
        packages: true,
        clientOnlyIslands: browserOnly,
      })
      if (browserOnly[0]) throw new Stays(browserOnly[0])
    }
  }

  function check(at: string): Result {
    const dir = realpathSync(at)
    const known = results.get(dir)
    // Two packages that import each other: neither can be the first to pass.
    if (known === 'running') return { javascript: 'imports a package that imports it' }
    if (known) return known
    results.set(dir, 'running')
    let result: Result = 'compiled'
    try {
      compile(dir)
    } catch (error) {
      if (error instanceof Stays) result = { javascript: error.message }
      else if (error instanceof PortableError)
        result = {
          javascript: `${shown(dir, error.file)}:${error.line}: ${error.reason}`,
        }
      else throw error
    }
    results.set(dir, result)
    return result
  }
  return check
}
