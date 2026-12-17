/**
 * `fyrqo doctor` and `fyrqo info` (RFC 0022): what is wrong with a project's setup and how to fix it, and the
 * facts a bug report needs. Neither prints a secret or an environment value.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { arch, platform, release } from 'node:os'
import { join, relative } from 'node:path'
import { resolveSecurity } from '#config/headers'
import { describeLists } from '#config/paths'
import { oldKeyFix } from './builtins.ts'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { findCrates } from './crates.ts'

/** Something `doctor` found: how bad, what, and how to fix it. */
export interface Finding {
  level: 'error' | 'warning'
  message: string
  fix: string
}

/** The lowest Bun the package runs on (`engines.bun`). */
const MIN_BUN = [1, 4, 0]

const json = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

const record = (value: unknown, key: string): Record<string, unknown> => {
  const v: unknown = value && typeof value === 'object' ? Reflect.get(value, key) : undefined
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v)) : {}
}

const older = (version: string, min: number[]): boolean => {
  const parts = version.split(/[.-]/).map(Number)
  for (let i = 0; i < min.length; i++) {
    const a = parts[i] ?? 0
    const b = min[i] ?? 0
    if (a !== b) return a < b
  }
  return false
}

/** `major.minor` of a version: what has to match between the package and the crate. */
const line = (version: string): string => version.split('.').slice(0, 2).join('.')

/** The newest modification time of the files under `dir` (0 when there are none). */
function newest(dir: string): number {
  if (!existsSync(dir)) return 0
  let t = 0
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) t = Math.max(t, statSync(join(entry.parentPath, entry.name)).mtimeMs)
  return t
}

/** Checks the project at `root` against the Fyrqo `version` that runs this. */
export async function doctor(
  root: string,
  version: string,
  runtime: { bun?: string; redact?: boolean } = { bun: Bun.version },
): Promise<Finding[]> {
  const out: Finding[] = []
  const pkg = json(join(root, 'package.json'))
  const deps = { ...record(pkg, 'dependencies'), ...record(pkg, 'devDependencies') }

  if (runtime.bun && older(runtime.bun, MIN_BUN))
    out.push({
      level: 'error',
      message: `Bun ${runtime.bun} is older than Fyrqo needs (${MIN_BUN.join('.')})`,
      fix: 'bun upgrade',
    })
  const old = Object.keys(deps).filter((name) => name.startsWith('@fyrqo/'))
  if (old.length > 0)
    out.push({
      level: 'error',
      message: `${old.join(', ')}: these packages are now part of fyrqo`,
      fix: 'bunx fyrqo migrate one-package',
    })
  const installed = json(join(root, 'node_modules', 'fyrqo', 'package.json'))
  const have =
    installed && typeof installed === 'object' ? Reflect.get(installed, 'version') : undefined
  if (typeof have === 'string' && have !== version)
    out.push({
      level: 'warning',
      message: `the fyrqo that ran is ${version}, the one installed is ${have}`,
      fix: "run the project's own: bunx fyrqo (or bun run), after bun install",
    })

  let config: ResolvedConfig
  try {
    config = await loadConfig(root, 'dev')
  } catch (e) {
    // Options that no longer exist, values of the wrong type: the config says which.
    out.push({
      level: 'error',
      message: runtime.redact
        ? 'Could not load fyrqo.config.ts'
        : e instanceof Error
          ? e.message.replace(/^\[fyrqo\]\s*/, '')
          : String(e),
      fix: runtime.redact
        ? 'Run fyrqo doctor locally to inspect the configuration error'
        : 'change fyrqo.config.ts as the message says (docs: /docs/config)',
    })
    return out
  }

  // Config keys a built-in plugin replaces (RFC 0031 §1): they work until 1.0.
  for (const use of config.oldKeys ?? [])
    out.push({
      level: 'warning',
      message: `\`${use.key}\` is the ${use.plugin}() plugin now, and works until 1.0`,
      fix: oldKeyFix(use),
    })

  // The Rust crates depend on the fyrqo crate of the same release.
  for (const crate of findCrates(root, config.backend.crate)) {
    const manifest = readFileSync(join(crate.dir, 'Cargo.toml'), 'utf8')
    const pinned = /^fyrqo\s*=\s*(?:"=?([\d.]+)"|\{[^}]*version\s*=\s*"=?([\d.]+)")/m.exec(manifest)
    const crateVersion = pinned?.[1] ?? pinned?.[2]
    if (crateVersion && line(crateVersion) !== line(version))
      out.push({
        level: 'error',
        message: `${relative(root, crate.dir)}/Cargo.toml uses the fyrqo crate ${crateVersion}, the package is ${version}`,
        fix: `set fyrqo = "${version}" in Cargo.toml`,
      })
  }

  // Generated types: missing, or older than the routes they describe.
  const types = join(config.workDir, 'types', 'routes.d.ts')
  if (config.routes.types) {
    if (!existsSync(types))
      out.push({
        level: 'warning',
        message: 'the route types have not been generated',
        fix: 'bunx fyrqo sync (fyrqo dev and fyrqo build also write them)',
      })
    else if (newest(config.routesDir) > statSync(types).mtimeMs)
      out.push({
        level: 'warning',
        message: 'the route types are older than the routes',
        fix: 'bunx fyrqo sync',
      })
  }
  const tsconfig = existsSync(join(root, 'tsconfig.json'))
    ? readFileSync(join(root, 'tsconfig.json'), 'utf8')
    : ''
  const work = relative(root, config.workDir)
  if (tsconfig && !tsconfig.includes(work))
    out.push({
      level: 'warning',
      message: `tsconfig.json does not include ${work}/types, so routes, env and locales are untyped`,
      fix: `add "${work}/types/**/*.d.ts" to "include" in tsconfig.json`,
    })

  // Secrets in files git would commit (RFC 0015).
  const ignore = existsSync(join(root, '.gitignore'))
    ? readFileSync(join(root, '.gitignore'), 'utf8')
    : ''
  const envFiles = readdirSync(root).filter(
    (f) => /^\.env(\..+)?$/.test(f) && !f.endsWith('.example'),
  )
  if (envFiles.length > 0 && !/^\.env/m.test(ignore))
    out.push({
      level: 'error',
      message: `${envFiles.join(', ')} ${envFiles.length === 1 ? 'is' : 'are'} not in .gitignore: secrets would be committed`,
      fix: 'add .env* to .gitignore (keep a .env.example without values)',
    })
  return out
}

/** What a bug report needs: versions, runtime, adapter, OS and the features in use. No values of anything secret. */
export async function info(root: string, version: string): Promise<string[]> {
  const lines = [
    `fyrqo        ${version}`,
    `bun          ${Bun.version}`,
    `node         ${process.versions.node ?? '-'}`,
    `os           ${platform()} ${release()} ${arch()}`,
  ]
  try {
    const config = await loadConfig(root, 'dev')
    const security = resolveSecurity(config.security)
    const features = [
      config.app.navigation && config.app.navigation !== 'document' ? 'client navigation' : '',
      config.i18n ? `i18n (${config.i18n.locales.length} locales)` : '',
      config.app.session ? `sessions (${config.app.session.store ?? 'cookie'})` : '',
      config.app.rateLimit ? 'rate limits' : '',
      security.preset ? `security preset ${security.preset}` : '',
      security.csp ? 'csp' : '',
      security.sri ? 'sri' : '',
      config.pwa ? 'pwa' : '',
      config.og ? 'og images' : '',
      existsSync(config.channelsDir) ? 'realtime' : '',
    ].filter(Boolean)
    const crates = findCrates(root, config.backend.crate)
    lines.push(
      `adapter      ${config.adapter?.name ?? 'none'}`,
      `backend      ${config.backend.runtime}${config.backend.routes ? ` (routes: ${describeLists(config.backend.routes)})` : ''}${crates.length ? `, ${crates.length} crate${crates.length === 1 ? '' : 's'}` : ''}`,
      `features     ${features.join(', ') || 'none'}`,
    )
  } catch (e) {
    lines.push(`config       does not load: ${e instanceof Error ? e.message : String(e)}`)
  }
  return lines
}
