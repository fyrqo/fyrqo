/**
 * `fyrqo doctor` and `fyrqo info` (RFC 0022): what is wrong with a project's setup and how to fix it, and the
 * facts a bug report needs. Neither prints a secret or an environment value.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { arch, platform, release } from 'node:os'
import { join, relative } from 'node:path'
import { resolveSecurity } from '#config/headers'
import { describeLists } from '#config/paths'
import { sharedInConfig } from './addresses.ts'
import { oldKeyFix } from './builtins.ts'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { findCrates } from './crates.ts'

/** Something `doctor` found: how bad, what, and how to fix it. */
export interface Finding {
  service?: string
  level: 'error' | 'warning'
  message: string
  fix: string
}

/** The lowest Bun the package runs on (`engines.bun`), which CI runs the tests on, too. */
const MIN_BUN = [1, 4, 5]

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

/** What a project is told that runs on an older Bun than Fyrqo needs. */
export const oldBun = (version: string): Finding | undefined =>
  older(version, MIN_BUN)
    ? {
        level: 'error',
        message: `Bun ${version} is older than Fyrqo needs (${MIN_BUN.join('.')})`,
        fix: 'bun upgrade',
      }
    : undefined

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

function enabledFeatures(config: ResolvedConfig) {
  const security = resolveSecurity(config.security)
  return [
    config.app.navigation && config.app.navigation !== 'document' ? 'client navigation' : '',
    config.i18n ? `i18n (${config.i18n.locales.length} locales)` : '',
    config.app.session ? `sessions (${config.app.session.store ?? 'cookie'})` : '',
    config.app.rateLimit ? 'rate limits' : '',
    security.preset ? `security preset ${security.preset}` : '',
    security.csp ? 'csp' : '',
    security.sri ? 'sri' : '',
    config.pwa ? 'pwa' : '',
    config.api.document ? 'OpenAPI' : '',
    config.api.docs ? 'API docs' : '',
    config.create?.types && config.create.types !== 'none' ? config.create.types : '',
    config.create?.schema && config.create.schema !== 'none' ? config.create.schema : '',
    config.og ? 'og images' : '',
    existsSync(config.channelsDir) ? 'realtime' : '',
  ].filter(Boolean)
}

/** The adapter the app is built with: the config's, else the one of its runtime. */
const adapterName = ({ adapter, backend }: ResolvedConfig): string =>
  adapter?.name ?? (backend.runtime === 'rust' ? 'fyrqo/adapters/rust' : 'fyrqo/adapters/bun')

/** Only dependency coordinates and output paths are safe to include in a bug report. */
function inventory(config: ResolvedConfig) {
  const { root } = config
  const crates = findCrates(root, config.backend.crate).map((crate) => {
    const manifest = readFileSync(join(crate.dir, 'Cargo.toml'), 'utf8')
    const pinned = /^fyrqo\s*=\s*(?:"=?([\d.]+)"|\{[^}]*version\s*=\s*"=?([\d.]+)")/m.exec(manifest)
    return { path: relative(root, crate.dir), version: pinned?.[1] ?? pinned?.[2] }
  })
  return {
    name: config.service?.name,
    runtime: config.backend.runtime,
    adapter: adapterName(config),
    output: relative(root, config.outDir),
    features: enabledFeatures(config),
    crates,
  }
}

/** The config of each service, or the app's own without any. */
async function appConfigs(config: ResolvedConfig): Promise<ResolvedConfig[]> {
  const result: ResolvedConfig[] = []
  for (const name of Object.keys(config.services))
    result.push(await loadConfig(config.root, 'dev', {}, name))
  return result.length ? result : [config]
}

const targets = async (config: ResolvedConfig) => (await appConfigs(config)).map(inventory)

export async function projectInfo(root: string, version: string) {
  return {
    version,
    bun: Bun.version,
    node: process.versions.node,
    os: platform(),
    arch: arch(),
    services: await targets(await loadConfig(root, 'dev')),
  }
}

async function checkServices(config: ResolvedConfig, version: string, out: Finding[]) {
  try {
    const apps = await appConfigs(config)
    for (const shared of sharedInConfig(config, apps)) out.push({ level: 'warning', ...shared })
    for (const target of apps.map(inventory)) {
      for (const crate of target.crates) {
        if (crate.version && line(crate.version) !== line(version))
          out.push({
            level: 'error',
            ...(target.name ? { service: target.name } : {}),
            message: `${target.name ? `${target.name}: ` : ''}${crate.path}/Cargo.toml uses the fyrqo crate ${crate.version}, the package is ${version}`,
            fix: `set fyrqo = "${version}" in Cargo.toml`,
          })
      }
    }
  } catch {
    out.push({
      level: 'error',
      message: 'Could not load a service entry',
      fix: 'Check each service entry and its dependencies.',
    })
  }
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

  const oldRuntime = runtime.bun && oldBun(runtime.bun)
  if (oldRuntime) out.push(oldRuntime)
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

  await checkServices(config, version, out)
  if (
    Object.keys(config.services).length &&
    !existsSync(join(config.workDir, 'types', 'services.d.ts'))
  )
    out.push({
      level: 'warning',
      message: 'the service types have not been generated',
      fix: 'bunx fyrqo sync',
    })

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
    (f) => /^\.(?:env|dev\.vars)(\..+)?$/.test(f) && !f.endsWith('.example') && !ignored(f, ignore),
  )
  if (envFiles.length > 0)
    out.push({
      level: 'error',
      message: `${envFiles.join(', ')} ${envFiles.length === 1 ? 'is' : 'are'} not in .gitignore: secrets would be committed`,
      fix: 'add .env* and .dev.vars* to .gitignore (keep a .env.example without values)',
    })
  return out
}

// Only top-level files are checked. The last matching rule wins, including negations.
function ignored(name: string, text: string) {
  let skip = false
  for (const raw of text.split(/\r?\n/)) {
    const rule = raw.trimEnd()
    if (!rule || rule.startsWith('#') || rule.endsWith('/')) continue
    const pattern = rule.replace(/^!\/?|^\//, '')
    if (new Bun.Glob(pattern).match(name)) skip = !rule.startsWith('!')
  }
  return skip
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
    if (Object.keys(config.services).length) {
      for (const t of await targets(config)) {
        lines.push(`service ${t.name}  ${t.runtime}  ${t.adapter}  ${t.output}`)
        lines.push(`  features   ${t.features.join(', ') || 'none'}`)
        for (const c of t.crates)
          lines.push(`  ${c.path}/Cargo.toml  fyrqo ${c.version ?? 'unversioned'}`)
      }
      return lines
    }
    const features = enabledFeatures(config)
    const crates = findCrates(root, config.backend.crate)
    lines.push(
      `adapter      ${adapterName(config)}`,
      `backend      ${config.backend.runtime}${config.backend.routes ? ` (routes: ${describeLists(config.backend.routes)})` : ''}${crates.length ? `, ${crates.length} crate${crates.length === 1 ? '' : 's'}` : ''}`,
      `features     ${features.join(', ') || 'none'}`,
    )
  } catch {
    lines.push('config       could not load the project or its services')
  }
  return lines
}
