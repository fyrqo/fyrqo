/**
 * `fyrqo packages`: which npm packages of the app compile for a target, written to `fyrqo.packages.json` for the app's
 * repository. The same installed packages and the same Fyrqo give the same bytes: no dates, no folders of a machine.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord } from '#config/guards'
import type { DepEquivalent } from './add.ts'
import { PACKAGES_FILE } from './out-dir.ts'
import { PACKAGE_TARGETS, type PackageTarget, type Result, rustChecker } from './package-check.ts'
import { npmGraph, resolvePackage } from './sbom.ts'

interface Checked {
  name: string
  version: string
  /** The app names it itself. The others came with one that it names. */
  direct: boolean
  results: Record<PackageTarget, Result>
}

const LABELS: Record<PackageTarget, string> = { rust: 'Rust' }

/** A package for one system (`os`, `cpu`): the next computer has another one in its place. */
function ofOneSystem(dir: string): boolean {
  const json: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  return isRecord(json) && ['os', 'cpu', 'libc'].some((field) => json[field] !== undefined)
}

function checkAll(root: string): Checked[] {
  const check = rustChecker()
  const all = new Map<string, Checked>()
  const graph = npmGraph(root, {
    integrity: new Map(),
    found: ({ name, version }, at) => {
      if (name === 'fyrqo' || ofOneSystem(at)) return false
      const key = `${name}@${version}`
      const rust = check(at)
      // One version in two folders can see two versions of what it imports: it compiles when both do.
      const before = all.get(key)
      if (!before || before.results.rust === 'compiled')
        all.set(key, { name, version, direct: false, results: { rust } })
      return true
    },
  })
  for (const ref of graph.roots) {
    const entry = all.get(ref.slice('npm:'.length))
    if (entry) entry.direct = true
  }
  return [...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry)
}

const fileText = (version: string, all: readonly Checked[]): string =>
  `${JSON.stringify(
    {
      fyrqo: version,
      packages: Object.fromEntries(all.map((p) => [`${p.name}@${p.version}`, p.results])),
    },
    null,
    2,
  )}\n`

const written = (root: string): string | undefined => {
  const file = join(root, PACKAGES_FILE)
  return existsSync(file) ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : undefined
}

/** Writes the file when it says something else. Returns whether it did. */
function write(root: string, text: string): boolean {
  if (written(root) === text) return false
  writeFileSync(join(root, PACKAGES_FILE), text)
  return true
}

export const updatePackages = (root: string, version: string): boolean =>
  write(root, fileText(version, checkAll(root)))

/** The packages that `names` ask for: of the app, or only installed there. */
function asked(root: string, all: Checked[], names: readonly string[]): Checked[] {
  return names.flatMap((name) => {
    const own = all.filter((p) => p.name === name)
    if (own.length > 0) return own
    const at = resolvePackage(name, root)
    if (!at) throw new Error(`[fyrqo] ${name} is not installed. Add it with \`fyrqo add ${name}\``)
    const json: unknown = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'))
    const version = isRecord(json) && typeof json.version === 'string' ? json.version : '0.0.0'
    return [{ name, version, direct: true, results: { rust: rustChecker()(at) } }]
  })
}

function instead({ builtin, crate, note }: DepEquivalent): string {
  const about = note ? ` (${note})` : ''
  if (builtin) return `\`${builtin}\` does this in Fyrqo${about}`
  return `Rust has the crate ${crate}${about}: \`fyrqo add crate:${crate}\``
}

export interface PackagesOptions {
  names: readonly string[]
  target: string | undefined
  /** Writes nothing: the file has to be up to date. */
  check: boolean
  equivalents: Readonly<Record<string, DepEquivalent>>
  log: (line: string) => void
}

/** Runs `fyrqo packages`. Returns whether it went well: `false` for a file that `check` finds out of date. */
export function packagesCommand(root: string, version: string, options: PackagesOptions): boolean {
  const { names, target, check, log } = options
  const targets = PACKAGE_TARGETS.filter((t) => target === undefined || t === target)
  if (targets.length === 0)
    throw new Error(`[fyrqo] --target is one of ${PACKAGE_TARGETS.join(', ')}, not ${target}`)
  const all = checkAll(root)
  const listed = names.length > 0 ? asked(root, all, names) : all.filter((p) => p.direct)
  for (const t of targets) {
    if (names.length === 0) {
      const compiled = all.filter((p) => p.results[t] === 'compiled').length
      log(`  ${compiled} of ${all.length} npm packages compile to ${LABELS[t]}`)
    }
    for (const { name, version: at, results } of listed) {
      const result = results[t]
      if (result === 'compiled') {
        log(`  ${name} ${at}: compiles to ${LABELS[t]}`)
        continue
      }
      log(`  ${name} ${at}: stays JavaScript, ${result.javascript}`)
      const other = Object.hasOwn(options.equivalents, name) ? options.equivalents[name] : undefined
      if (other) log(`    ${instead(other)}`)
    }
  }
  const more = all.length - listed.length
  if (names.length === 0 && more > 0) log(`  and ${more} that these bring in: see ${PACKAGES_FILE}`)
  const text = fileText(version, all)
  if (check) {
    const before = written(root)
    if (before === text) {
      log(`  ${PACKAGES_FILE} is up to date`)
      return true
    }
    log(
      `  ${PACKAGES_FILE} ${before === undefined ? 'is missing' : 'is out of date'}: run \`fyrqo packages\` and commit it`,
    )
    return false
  }
  log(`  ${PACKAGES_FILE} ${write(root, text) ? 'written' : 'is up to date'}`)
  return true
}
