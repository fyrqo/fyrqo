/**
 * Finds the packages of a feature (RFC 0013) where the app installed them. They are never fyrqo's dependencies, so
 * they are resolved from the app's root; then from fyrqo itself, which finds the same folder in a hoisted install
 * and the workspace's copies in this repository.
 */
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

/**
 * Throws the feature's install command unless everything it needs resolves from the app: its packages by default,
 * or the files given (`@fontsource/inter/files/…`), each standing for its package.
 */
export function requirePackages(
  root: string,
  feature: Feature,
  specifiers: readonly string[] = FEATURE_PACKAGES[feature].packages,
): void {
  const missing = new Set<string>()
  for (const spec of specifiers) {
    const name = packageName(spec)
    if (spec === name ? !installed(root, name) : !resolveFrom(root, spec)) missing.add(name)
  }
  if (missing.size > 0) throw new Error(missingPackages(feature, [...missing]))
}
