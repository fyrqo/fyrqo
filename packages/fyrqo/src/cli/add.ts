/**
 * `fyrqo add <name>`: an npm package into package.json, or `crate:<name>` into the app's
 * Rust crate (created on first use). In a portable app, a server npm package with a known
 * Rust equivalent gets a hint for a `runtime({ ts, rust })` pair. `fyrqo add <feature>` (images, icons, og,
 * cloudflare, tauri) runs the install command the docs give for that feature's packages, which fyrqo never
 * installs itself (RFC 0013); `fyrqo add cloudflare` also sets the app up for Cloudflare Workers.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { CLOUDFLARE_CONFIG_FILES } from '#config/defaults'
import depsMap from '#config/deps-map.json' with { type: 'json' }
import {
  FEATURE_PACKAGES,
  type Feature,
  installCommand,
  installDocs,
  isFeature,
} from '#config/packages'
import type { ResolvedConfig } from './config.ts'

export interface DepEquivalent {
  crate?: string
  builtin?: string
  note?: string
}

/** Known equivalents: the built-in map, extended or overridden by `deps.map`. */
export function equivalents(config: ResolvedConfig): Record<string, DepEquivalent> {
  return { ...(depsMap as Record<string, DepEquivalent>), ...config.deps.map }
}

/** The app's Rust crate (`backend.crate`), created on first use. */
export function ensureCrate(config: ResolvedConfig, fyrqoDep: string): string {
  const dir = join(config.root, config.backend.crate)
  const toml = join(dir, 'Cargo.toml')
  if (existsSync(toml)) return toml
  const pkgName =
    (JSON.parse(readFileSync(join(config.root, 'package.json'), 'utf8')) as { name?: string }).name
      ?.replace(/^@[^/]+\//, '')
      .replace(/[^a-z0-9_-]/gi, '-') ?? 'app'
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(
    toml,
    `[package]
name = "${pkgName}-server"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
fyrqo = ${fyrqoDep}
serde = { version = "1", features = ["derive"] }

# Its own workspace: \`fyrqo build\` adds it to the generated crates by path.
[workspace]
`,
  )
  writeFileSync(
    join(dir, 'src', 'lib.rs'),
    `//! Rust functions for this app. Mark one with \`#[fyrqo::export]\` and import it in TS:
//! \`import { greet } from 'rust:${pkgName.replace(/-/g, '_')}_server'\`.

/// An example: called from TS as \`await greet('you')\`.
#[fyrqo::export]
pub fn greet(name: &str) -> String {
    format!("Hello, {name}!")
}
`,
  )
  return toml
}

/** The Wrangler config a new Cloudflare app starts with (the starter writes the same one). */
export function wranglerStarter(name: string): string {
  return `// Yours: bindings, vars, routes, crons. Fyrqo adds main, assets and the compatibility settings
// when it builds (dist/cloudflare/wrangler.json). See https://www.fyrqo.com/docs/cloudflare
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "${name}"
  // "kv_namespaces": [{ "binding": "KV", "id": "…" }],
  // "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "…" }]
}
`
}

/** A Worker name from the app's package name or folder (as the adapter derives it). */
function workerName(root: string): string {
  let name = basename(root)
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown }
    if (typeof pkg.name === 'string' && pkg.name) name = pkg.name.replace(/^@[^/]+\//, '')
  } catch {
    // No package.json: the folder name.
  }
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
  return clean || 'fyrqo-app'
}

/** Keys of a Wrangler config Fyrqo writes itself: the build refuses them in the app's config. */
const OWNED_KEYS = ['main', 'pages_build_output_dir', 'directory'] as const

/**
 * The file side of `fyrqo add cloudflare`: writes `wrangler.jsonc` when the app has no Wrangler
 * config and puts `cloudflareAdapter()` in `fyrqo.config.ts`. Returns what to tell the user.
 */
export function setupCloudflare(root: string): string[] {
  const notes: string[] = []
  const existing = CLOUDFLARE_CONFIG_FILES.find((f) => existsSync(join(root, f)))
  if (!existing) {
    writeFileSync(join(root, 'wrangler.jsonc'), wranglerStarter(workerName(root)))
    notes.push('wrote wrangler.jsonc: put your bindings there')
  } else {
    const text = readFileSync(join(root, existing), 'utf8')
    const toml = existing.endsWith('.toml')
    const owned = OWNED_KEYS.filter((k) =>
      toml ? new RegExp(`^\\s*${k}\\s*=`, 'm').test(text) : text.includes(`"${k}"`),
    )
    notes.push(
      owned.length > 0
        ? `${existing}: remove ${owned.map((k) => (k === 'directory' ? 'assets.directory' : k)).join(', ')}; Fyrqo writes ${owned.length > 1 ? 'them' : 'it'} when it builds (queue, cron and Durable Object code goes in src/worker.ts)`
        : `kept ${existing}`,
    )
  }
  const file = join(root, 'fyrqo.config.ts')
  const config = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  if (config?.includes('cloudflareAdapter(')) return notes
  if (config && !/\badapter\s*:/.test(config) && config.includes('defineConfig({')) {
    writeFileSync(
      file,
      `import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'\n${config.replace(
        'defineConfig({',
        'defineConfig({\n  adapter: cloudflareAdapter(),',
      )}`,
    )
    notes.push('fyrqo.config.ts: adapter: cloudflareAdapter()')
  } else
    notes.push(
      "fyrqo.config.ts: set adapter: cloudflareAdapter() (import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare')",
    )
  return notes
}

/** What to do after installing a feature's packages. */
const NEXT: Record<Feature, string> = {
  images:
    'import an image (`import hero from \'./hero.jpg\'`) and render it with `<Image src={hero} alt="…" />`.',
  icons: "set `icon: 'src/icon.svg'` in fyrqo.config.ts; `fyrqo build` draws every icon from it.",
  og: "set `og: { site: 'https://…', name: '…' }` in fyrqo.config.ts; `fyrqo build` draws a preview image for every prerendered page.",
  cloudflare:
    '`fyrqo sync` types ctx.platform.env from wrangler.jsonc, `fyrqo dev` runs the bindings locally, and `fyrqo build && wrangler deploy` ships it.',
  tauri:
    "call `installTauri()` from 'fyrqo/tauri/client' in client code; `fyrqo tauri init` scaffolds src-tauri.",
}

/** Installs a feature's packages with the command its docs give (no versions: the app's package manager picks). */
async function addFeature(feature: Feature, root: string): Promise<void> {
  console.log(`  ${installCommand(feature)}`)
  await run(['bun', 'add', '-d', ...FEATURE_PACKAGES[feature].packages], root)
  if (feature === 'cloudflare') for (const note of setupCloudflare(root)) console.log(`  ${note}`)
  console.log(`\n  Next: ${NEXT[feature]} ${installDocs(feature)}\n`)
}

async function run(cmd: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${cmd.join(' ')} failed (exit ${code})`)
}

export async function add(
  config: ResolvedConfig,
  names: string[],
  options: { dev: boolean; cargo: string; fyrqoDep: string },
): Promise<void> {
  if (names.length === 0)
    throw new Error(
      `Usage: fyrqo add <npm-package | crate:name[@version] | ${Object.keys(FEATURE_PACKAGES).join(' | ')}>...`,
    )
  for (const name of names) if (isFeature(name)) await addFeature(name, config.root)
  const crates = names.filter((n) => n.startsWith('crate:')).map((n) => n.slice('crate:'.length))
  const npm = names.filter((n) => !n.startsWith('crate:') && !isFeature(n))
  if (crates.length > 0) {
    const toml = ensureCrate(config, options.fyrqoDep)
    await run([options.cargo, 'add', '--manifest-path', toml, ...crates], config.root)
    console.log(
      `  added ${crates.join(', ')} to ${relative(config.root, toml)}. Use it in a #[fyrqo::export] function, then import that from 'rust:…'.`,
    )
  }
  if (npm.length > 0) {
    await run(['bun', 'add', ...(options.dev ? ['-d'] : []), ...npm], config.root)
    if (!config.portable || options.dev) return
    const map = equivalents(config)
    for (const name of npm) {
      const bare = name.replace(/(?<=.)@.*$/, '')
      const eq = map[bare]
      if (!eq) continue
      if (eq.builtin) {
        console.log(
          `  ${bare}: on the server, \`${eq.builtin}\` does this on both runtimes (${eq.note ?? ''}).`,
        )
        continue
      }
      console.log(`
  ${bare} is npm: fine in islands, but server code in a portable app needs a Rust side too.
  Rust equivalent: ${eq.crate}${eq.note ? ` (${eq.note})` : ''}. Add it with \`fyrqo add crate:${eq.crate}\`, wrap it:

    #[fyrqo::export]
    pub fn my_fn(…) -> … { ${eq.crate?.replace(/-/g, '_')}::… }

  and pair the two in TS:

    import { runtime } from 'fyrqo/server'
    import thing from '${bare}'
    export const myFn = runtime({ ts: (…) => thing(…), rust: '<crate>::my_fn' })
`)
    }
  }
}
