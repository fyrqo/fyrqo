/** Rust: functions of the app's own crates, and the system a Rust server is compiled for. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Language, OnHost, OnSystem } from './matrix.ts'
import type { System } from './systems.ts'

/** What Rust calls each system. */
export const TRIPLES: Record<System, string> = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64-musl': 'x86_64-unknown-linux-musl',
  'linux-arm64-musl': 'aarch64-unknown-linux-musl',
  'macos-x64': 'x86_64-apple-darwin',
  'macos-arm64': 'aarch64-apple-darwin',
  'windows-x64': 'x86_64-pc-windows-msvc',
  'windows-arm64': 'aarch64-pc-windows-msvc',
}

/** Whether the installed Rust has the standard library for a target. */
function hasTarget(triple: string): boolean {
  const rustc = Bun.which('rustc')
  if (!rustc) return false
  const { stdout, success } = Bun.spawnSync([rustc, '--print', 'sysroot'], { stderr: 'ignore' })
  return success && existsSync(join(stdout.toString().trim(), 'lib', 'rustlib', triple, 'lib'))
}

const ADDON: OnHost = { forms: ['in process'], tried: true }
const ADDON_UNTRIED: OnHost = { forms: ['in process'], tried: false }
const WASM: OnHost = { forms: ['wasm'], tried: true }
const UNTRIED: OnSystem = { tried: false }

export const rust: Language = {
  name: 'Rust',
  scheme: 'rust:',
  hosts: {
    bun: ADDON,
    node: ADDON,
    deno: ADDON,
    rust: { ...ADDON, note: 'compiled into the server' },
    netlify: ADDON,
    lambda: ADDON,
    cloudflare: WASM,
    'cloudflare-rust': { ...WASM, note: 'compiled into the Worker' },
    vercel: WASM,
    static: { ...ADDON, note: 'while the pages are made' },
    tauri: { ...ADDON_UNTRIED, note: 'compiled into the app' },
    other: ADDON_UNTRIED,
    edge: { forms: ['wasm'], tried: false },
    browser: { none: 'The functions of your crates run on the server' },
  },
  systems: {
    'linux-x64': { tried: true },
    'linux-arm64': { tried: true },
    'linux-x64-musl': UNTRIED,
    'linux-arm64-musl': UNTRIED,
    'macos-x64': { tried: true },
    'macos-arm64': { tried: true },
    'windows-x64': { tried: true },
    'windows-arm64': { tried: true },
  },
  lacks: (system, machine) => {
    if (!system || system === machine || hasTarget(TRIPLES[system])) return undefined
    return `This machine's Rust can't compile for ${system}: \`rustup target add ${TRIPLES[system]}\` adds the target, and it needs a linker and a C compiler for it too`
  },
  open: async (use) => (await import('../rust-functions.ts')).openRust(use),
}
