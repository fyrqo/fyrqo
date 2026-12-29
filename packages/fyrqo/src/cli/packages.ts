/**
 * Finds the packages of a feature (RFC 0013) where the app installed them. They are never fyrqo's dependencies, so
 * they are resolved from the app's root; then from fyrqo itself, which finds the same folder in a hoisted install
 * and the workspace's copies in this repository.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, posix } from 'node:path'
import { FEATURE_PACKAGES, type Feature, missingPackages } from '#config/packages'

/** The file `specifier` names, imported from the app at `root` (else from fyrqo), or `undefined`. */
export function resolveFrom(root: string, specifier: string): string | undefined {
  for (const from of [root, import.meta.dir]) {
    try {
      return Bun.resolveSync(specifier, from)
    } catch {
      // Not installed there: try the next place.
    }
  }
  return undefined
}

/** `@scope/name/file` → `@scope/name`, `name/file` → `name`. */
export const packageName = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/')

/** Whether a package is installed: its package.json, or its entry when its `exports` hide package.json. */
const installed = (root: string, name: string): boolean =>
  resolveFrom(root, `${name}/package.json`) !== undefined || resolveFrom(root, name) !== undefined

/** The folder of an installed package, or `undefined` when its `exports` hide package.json. */
function folderOf(root: string, name: string): string | undefined {
  const manifest = resolveFrom(root, `${name}/package.json`)
  return manifest && dirname(manifest)
}

/** Says that an installed package has no such file, and which one of the same name it has with another ending. */
function missingFile(root: string, specifier: string): string {
  const name = packageName(specifier)
  const file = specifier.slice(name.length + 1)
  const folder = folderOf(root, name)
  const said = `${name} is installed, but has no file \`${file}\``
  if (!folder) return `${said}.`
  const manifest: unknown = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  const version = manifest instanceof Object ? Reflect.get(manifest, 'version') : undefined
  const place = join(folder, dirname(file))
  const stem = (path: string): string => basename(path, extname(path))
  const other = (existsSync(place) ? readdirSync(place) : []).find((f) => stem(f) === stem(file))
  return `${said} in version ${version}.${other ? ` It has \`${posix.join(name, dirname(file), other)}\`.` : ''}`
}

/**
 * Throws the feature's install command unless everything it needs resolves from the app: its packages by default,
 * or the files given (`@fontsource/inter/files/…`). A file that an installed package lacks is named instead.
 */
export function requirePackages(
  root: string,
  feature: Feature,
  specifiers: readonly string[] = FEATURE_PACKAGES[feature].packages,
): void {
  const missing = new Set(specifiers.map(packageName).filter((name) => !installed(root, name)))
  if (missing.size > 0) throw new Error(missingPackages(feature, [...missing]))
  const lost = specifiers.find((spec) => spec !== packageName(spec) && !resolveFrom(root, spec))
  if (lost) throw new Error(`${FEATURE_PACKAGES[feature].feature}: ${missingFile(root, lost)}`)
}
