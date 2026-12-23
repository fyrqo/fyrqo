/**
 * `fyrqo add <name>`: an npm package into package.json, or `crate:<name>` into the app's
 * Rust crate (created on first use). In a portable app, a server npm package with a known
 * Rust equivalent gets a hint for a `runtime({ ts, rust })` pair. `fyrqo add <feature>` (images, icons, og,
 * cloudflare, tauri) runs the install command the docs give for that feature's packages, which fyrqo never
 * installs itself (RFC 0013); `fyrqo add cloudflare` also sets the app up for Cloudflare Workers.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { workerName } from '#adapters/cloudflare/config'
import { CLOUDFLARE_CONFIG_FILES } from '#config/defaults-hosts'
import depsMap from '#config/deps-map.json' with { type: 'json' }
import {
  FEATURE_PACKAGES,
  type Feature,
  installCommand,
  installDocs,
  isFeature,
} from '#config/packages'
import type { ResolvedConfig } from './config.ts'
import { ConfigEdit } from './config-edit.ts'
import { withFeatures } from './crate-version.ts'
import { CONFIG_FILE } from './out-dir.ts'
import { current, type ProjectFile, writePlan } from './project-files.ts'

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
  if (current(config.root, toml) !== undefined) return toml
  const pkgName =
    (JSON.parse(readFileSync(join(config.root, 'package.json'), 'utf8')) as { name?: string }).name
      ?.replace(/^@[^/]+\//, '')
      .replace(/[^a-z0-9_-]/gi, '-') ?? 'app'
  const files: ProjectFile[] = [
    {
      file: toml,
      source: `[package]
name = "${pkgName}-server"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
# Without the built-in plugins' features: \`fyrqo build\` turns on those the app lists.
fyrqo = ${withFeatures(fyrqoDep, [], false)}
serde = { version = "1", features = ["derive"] }

# Its own workspace: \`fyrqo build\` adds it to the generated crates by path.
[workspace]
`,
    },
  ]
  const lib = join(dir, 'src', 'lib.rs')
  if (current(config.root, lib) === undefined)
    files.push({
      file: lib,
      source: `//! Rust functions for this app. Mark one with \`#[fyrqo::export]\` and import it in TS:
//! \`import { greet } from 'rust:${pkgName.replace(/-/g, '_')}_server'\`.

/// An example: called from TS as \`await greet('you')\`.
#[fyrqo::export]
pub fn greet(name: &str) -> String {
    format!("Hello, {name}!")
}
`,
    })
  writePlan(config.root, files, false)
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

/** Keys of a Wrangler config Fyrqo writes itself: the build refuses them in the app's config. */
const OWNED_KEYS = ['main', 'pages_build_output_dir', 'directory'] as const

/**
 * The file side of `fyrqo add cloudflare`: writes `wrangler.jsonc` when the app has no Wrangler
 * config and puts `cloudflareAdapter()` in `fyrqo.config.ts`. Returns what to tell the user.
 */
export function wranglerPlan(root: string, files: ProjectFile[]) {
  const notes: string[] = []
  const existing = CLOUDFLARE_CONFIG_FILES.find((f) => existsSync(join(root, f)))
  if (!existing) {
    files.push({ file: join(root, 'wrangler.jsonc'), source: wranglerStarter(workerName(root)) })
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
  return notes
}

export function setupCloudflare(root: string): string[] {
  const files: ProjectFile[] = []
  const notes = wranglerPlan(root, files)
  const ignore = join(root, '.gitignore')
  const initial = current(root, ignore)
  const content = initial ?? ''
  const missing = ['.wrangler', '.dev.vars', '.dev.vars.*'].filter(
    (name) => !content.split(/\r?\n/).includes(name),
  )
  if (missing.length)
    files.push({
      file: ignore,
      ...(initial === undefined ? {} : { before: initial }),
      source:
        content + (content && !content.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n',
    })
  const file = join(root, CONFIG_FILE)
  const before = current(root, file)
  if (before) {
    const edit = new ConfigEdit(before)
    if (!edit.has('adapter')) {
      const local = edit.use('cloudflareAdapter', 'fyrqo/adapters/cloudflare')
      edit.add('adapter', local + '()')
      files.push({ file, before, source: edit.text })
      notes.push(CONFIG_FILE + ': adapter: ' + local + '()')
    }
  }
  if (!files.some((p) => p.file === file) && !before?.includes("from 'fyrqo/adapters/cloudflare'"))
    notes.push(
      "fyrqo.config.ts: set adapter: cloudflareAdapter() (import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare')",
    )
  writePlan(root, files, false)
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
  const proc = Bun.spawn(cmd, { cwd, env: process.env, stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${cmd.join(' ')} failed (exit ${code})`)
}

export async function add(
  config: ResolvedConfig,
  names: string[],
  options: { npm?: boolean; dev: boolean; cargo: string; fyrqoDep: string },
): Promise<void> {
  if (names.length === 0)
    throw new Error(
      `Usage: fyrqo add <npm-package | crate:name[@version] | ${Object.keys(FEATURE_PACKAGES).join(' | ')}>...`,
    )
  if (!options.npm)
    for (const name of names) if (isFeature(name)) await addFeature(name, config.root)
  const crates = options.npm
    ? []
    : names.filter((n) => n.startsWith('crate:')).map((n) => n.slice('crate:'.length))
  const npm = options.npm ? names : names.filter((n) => !n.startsWith('crate:') && !isFeature(n))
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
