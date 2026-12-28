/**
 * The oldest Bun that `engines` promises, for the preflight's units `oldest:<area>`: they run the unit tests on it. It is
 * installed once into `.fyrqo/oldest-bun`, from npm, and again when `engines` names another version.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const VERSION = /"engines":\s*\{\s*"bun":\s*">=(\d+\.\d+\.\d+)"/

/** The version `engines.bun` of the package an app installs begins with. */
export function oldestVersion(root: string): string {
  const version = VERSION.exec(readFileSync(join(root, 'packages/fyrqo/package.json'), 'utf8'))?.[1]
  if (!version) throw new Error('packages/fyrqo/package.json: no `engines.bun` like ">=1.2.3"')
  return version
}

/** The folder with that `bun`, to put first in `PATH`. */
export function oldestBun(root: string): string {
  const version = oldestVersion(root)
  const dir = join(root, '.fyrqo', 'oldest-bun', version)
  const bin = join(dir, 'node_modules', '.bin')
  const runs = (): boolean =>
    existsSync(join(bin, 'bun')) &&
    Bun.spawnSync([join(bin, 'bun'), '--version'])
      .stdout.toString()
      .trim() === version
  if (runs()) return bin
  mkdirSync(dir, { recursive: true })
  const manifest = { private: true, dependencies: { bun: version }, trustedDependencies: ['bun'] }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const { stderr } = Bun.spawnSync(['bun', 'install'], { cwd: dir })
  if (!runs()) throw new Error(`Bun ${version} could not be installed in ${dir}:\n${stderr}`)
  return bin
}
