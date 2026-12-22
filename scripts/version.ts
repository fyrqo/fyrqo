/**
 * `changeset version`, then the same version for the Rust crates and in bun.lock. The crates are released with
 * `fyrqo` (the CLI pins them with `=<its version>`), so the Cargo workspace version and the crates' pins on each
 * other follow `fyrqo`'s version. `create-fyrqo` has its own version and writes `^<fyrqo's version>` into new apps
 * (`packages/create-fyrqo/src/versions.ts`, regenerated here).
 *
 *   bun scripts/version.ts           what the release workflow runs ("Version Packages" PR)
 *   bun scripts/version.ts --cargo   only sync Cargo.toml files to packages/fyrqo/package.json
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')

/**
 * Cargo.toml text with the workspace version and the internal `fyrqo*` pins set to `version`, and an app crate's
 * `fyrqo = "X.Y"` (the examples) moved to the release's major.minor.
 */
export function syncCargo(toml: string, version: string): string {
  const minor = version.split('.').slice(0, 2).join('.')
  return toml
    .replace(/(\[workspace\.package\][^[]*?\nversion = )"[^"]*"/, `$1"${version}"`)
    .replace(/^(fyrqo[a-z-]* = \{ path = "[^"]+", version = )"[^"]*"/gm, `$1"=${version}"`)
    .replace(/^(fyrqo[a-z-]* = )"\^?\d+\.\d+"/gm, `$1"${minor}"`)
    .replace(/^(fyrqo[a-z-]* = \{ version = )"\^?\d+\.\d+"/gm, `$1"${minor}"`)
}

/** `1.2.3` → `1.2.4`. */
export function bumpPatch(version: string): string {
  const [major, minor, patch] = version.split('.')
  return `${major}.${minor}.${Number(patch) + 1}`
}

/** A changelog with a new release on top: `## version`, `### Patch Changes`, one entry. */
export function addPatchEntry(changelog: string, version: string, entry: string): string {
  const [title = '', ...rest] = changelog.split('\n')
  return [title, '', `## ${version}`, '', '### Patch Changes', '', `- ${entry}`, ...rest].join('\n')
}

/** What a changelog says about a version: the text between its heading and the next version's. */
export function changelogSection(changelog: string, version: string): string {
  const lines = changelog.split('\n')
  const from = lines.indexOf(`## ${version}`)
  if (from < 0) throw new Error(`The changelog has no section for ${version}`)
  const next = lines.findIndex((line, i) => i > from && line.startsWith('## '))
  return lines
    .slice(from + 1, next < 0 ? undefined : next)
    .join('\n')
    .trim()
}

/**
 * create-fyrqo's release when it has none of its own: new apps get `^<fyrqo's version>` from it, so when that
 * changes, the published create-fyrqo must change too (0.7.1 shipped without one: `bun create fyrqo` kept writing
 * `^0.7.0`). Undefined when fyrqo's version didn't change or create-fyrqo is released anyway.
 */
export function followingRelease(
  fyrqo: { before: string; after: string },
  create: { before: string; after: string },
): string | undefined {
  if (fyrqo.before === fyrqo.after || create.before !== create.after) return undefined
  return bumpPatch(create.after)
}

/** The Cargo.toml files a release keeps in step: the workspace, its crates, the examples' crates. */
export const CARGO_FILES = [
  'Cargo.toml',
  'crates/*/Cargo.toml',
  'examples/*/server/Cargo.toml',
  // A service's own crate (RFC 0031 §3).
  'examples/*/services/*/crate/Cargo.toml',
]

if (import.meta.main) {
  const run = (cmd: string[]): void => {
    const r = Bun.spawnSync(cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' })
    if (r.exitCode !== 0) process.exit(r.exitCode ?? 1)
  }
  const versionOf = (pkg: string): string =>
    JSON.parse(readFileSync(join(root, 'packages', pkg, 'package.json'), 'utf8')).version as string
  const before = { fyrqo: versionOf('fyrqo'), create: versionOf('create-fyrqo') }
  if (!process.argv.includes('--cargo')) run(['bunx', 'changeset', 'version'])
  const version = versionOf('fyrqo')
  const createNext = followingRelease(
    { before: before.fyrqo, after: version },
    { before: before.create, after: versionOf('create-fyrqo') },
  )
  if (createNext && !process.argv.includes('--cargo')) {
    const pkgPath = join(root, 'packages', 'create-fyrqo', 'package.json')
    const pkg = readFileSync(pkgPath, 'utf8')
    writeFileSync(pkgPath, pkg.replace(/"version": "[^"]+"/, `"version": "${createNext}"`))
    const logPath = join(root, 'packages', 'create-fyrqo', 'CHANGELOG.md')
    const entry = `New apps depend on \`fyrqo\` ^${version}.`
    writeFileSync(logPath, addPatchEntry(readFileSync(logPath, 'utf8'), createNext, entry))
    console.log(`create-fyrqo: ${createNext} (new apps get fyrqo ^${version})`)
  }
  const files = CARGO_FILES.flatMap((g) => [...new Bun.Glob(g).scanSync(root)])
  for (const f of files) {
    const p = join(root, f)
    const before = readFileSync(p, 'utf8')
    const after = syncCargo(before, version)
    if (after !== before) writeFileSync(p, after)
  }
  // create-fyrqo's `FYRQO_VERSION` follows the new version.
  run(['bun', join(root, 'scripts', 'gen-imports.ts')])
  run(['cargo', 'update', '--workspace']) // online: a fresh CI runner has no local crates index
  // bun.lock records each workspace package's version: keep it in the same commit.
  if (!process.argv.includes('--cargo')) run(['bun', 'install'])
  console.log(`crates: ${version}`)
}
