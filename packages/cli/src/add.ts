/**
 * `fyrqo add <name>`: an npm package into package.json, or `crate:<name>` into the app's
 * Rust crate (created on first use). In a portable app, a server npm package with a known
 * Rust equivalent gets a hint for a `runtime({ ts, rust })` pair.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import depsMap from '@fyrqo/config/deps-map.json' with { type: 'json' }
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
    throw new Error('Usage: fyrqo add <npm-package | crate:name[@version]>...')
  const crates = names.filter((n) => n.startsWith('crate:')).map((n) => n.slice('crate:'.length))
  const npm = names.filter((n) => !n.startsWith('crate:'))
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
