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
}

/** The Cargo.toml files a release keeps in step: the workspace, its crates, the examples' crates. */
export const CARGO_FILES = ['Cargo.toml', 'crates/*/Cargo.toml', 'examples/*/server/Cargo.toml']

if (import.meta.main) {
  const run = (cmd: string[]): void => {
    const r = Bun.spawnSync(cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' })
    if (r.exitCode !== 0) process.exit(r.exitCode ?? 1)
  }
  if (!process.argv.includes('--cargo')) run(['bunx', 'changeset', 'version'])
  const version = JSON.parse(readFileSync(join(root, 'packages', 'fyrqo', 'package.json'), 'utf8'))
    .version as string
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
