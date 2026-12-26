/**
 * `rust:` imports in the server's bundle: the dev addon, a release addon next to the bundle (Bun, Node, Deno), or
 * WebAssembly on edge targets. The Rust runtime links the crates directly.
 */
import { join } from 'node:path'
import { findCrates, type RustLoader, rustImportPlugin, WASM_FILE } from './crates.ts'
import type { LanguageBuild, LanguageUse } from './languages/build.ts'
import { choiceLine } from './languages/matrix.ts'
import { buildAddon, buildWasm, writeRustTypes } from './rust.ts'
import { ADDON_FILE } from './rust-addon.ts'

async function loaderOf(use: LanguageUse): Promise<RustLoader> {
  const { config, serverDir, crates, runs, addon, choice } = use
  if (!crates.some((c) => c.exports.length > 0))
    return { kind: 'stub', reason: 'No #[fyrqo::export] functions found.' }
  // What any build has: the types are the same whatever this one is for.
  writeRustTypes(config.workDir, findCrates(config.root, config.backend.crate))
  // loadApp runs the TS handler directly, even for a project deployed as a Rust binary.
  // It has no dev watcher to compile the bindings before the first request.
  if (runs === 'test') {
    const file = await buildAddon(config, crates, join(serverDir, ADDON_FILE), { release: false })
    return { kind: 'addon', file }
  }
  if (runs === 'dev')
    return addon
      ? { kind: 'addon', file: addon }
      : { kind: 'stub', reason: 'The Rust addon failed to build; see the dev server output.' }
  // The Rust runtime links the crates; the TS bundle (used for checks) loads an addon only if
  // one is supplied through FYRQO_ADDON.
  // On an edge target the deployed server is the Rust Worker; the TS bundle there can't load
  // a Node addon at all.
  if (config.backend.runtime === 'rust')
    return config.adapter?.serverTarget === 'browser'
      ? {
          kind: 'stub',
          reason: 'The Rust runtime links the crates; this TS bundle is not deployed.',
        }
      : { kind: 'addon' }
  const log = (message: string): void => console.log(`  ${message}`)
  const { form, system } = choice()
  if (form === 'wasm') {
    const glue = await buildWasm(config, crates, join(serverDir, WASM_FILE), log)
    return { kind: 'wasm', file: `./${WASM_FILE}`, ...(glue ? { glue } : {}) }
  }
  const release = config.rust.release
  await buildAddon(config, crates, join(serverDir, ADDON_FILE), { release, system, log })
  return { kind: 'addon' }
}

/** Rust's part of a build. */
export async function openRust(use: LanguageUse): Promise<LanguageBuild> {
  const loader = await loaderOf(use)
  const { config, crates, runs, choice } = use
  const called = crates.filter((c) => c.exports.length > 0)
  return {
    server: rustImportPlugin(crates, loader),
    ...(runs === 'test' && loader.kind === 'addon' ? { target: 'bun' } : {}),
    lines: () =>
      config.backend.runtime === 'rust'
        ? []
        : called.map((c) => choiceLine(`rust:${c.ident}`, choice())),
  }
}
