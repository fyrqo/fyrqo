/** Duoryn (RFC 0046): functions in the app's own `.duo` files. */

import { DUORYN_ARM64_LEAST } from '#config/defaults-duoryn'
import type { Language, OnHost, OnSystem } from './matrix.ts'
import type { System } from './systems.ts'

/** Machines on which its compiler has made programs that were tried on the system they are for. */
const COMPILES_ON: ReadonlySet<System> = new Set<System>([
  'linux-x64',
  'linux-x64-musl',
  'linux-arm64',
  'macos-x64',
  'macos-arm64',
  'windows-x64',
  'windows-arm64',
])

const NEEDS = `with Duoryn ${DUORYN_ARM64_LEAST} or newer`
const none = (system: string): OnSystem => ({ none: `Duoryn has no native form for ${system}` })
const PROGRAM: OnHost = { forms: ['program', 'wasm'], tried: true }
const WASM: OnHost = { forms: ['wasm'], tried: true }
const WASM_UNTRIED: OnHost = { forms: ['wasm'], tried: false }
const INSIDE: OnHost = { forms: ['inside'], tried: true }
const NOT_ON_WINDOWS =
  'On Windows no JavaScript runs beside a Rust server. It would take a named pipe in place of the local socket, on both sides'

export const duoryn: Language = {
  name: 'Duoryn',
  scheme: 'duo:',
  hosts: {
    bun: PROGRAM,
    node: PROGRAM,
    deno: PROGRAM,
    rust: {
      forms: ['inside', 'program', 'beside'],
      tried: true,
      note: 'the other two for a function that needs files, a network connection or an environment variable',
      except: { 'windows-x64': NOT_ON_WINDOWS, 'windows-arm64': NOT_ON_WINDOWS },
    },
    netlify: WASM,
    lambda: WASM,
    cloudflare: WASM,
    'cloudflare-rust': INSIDE,
    vercel: WASM,
    static: { ...WASM, note: 'while the pages are made' },
    tauri: INSIDE,
    other: WASM_UNTRIED,
    edge: WASM_UNTRIED,
    browser: WASM,
  },
  systems: {
    'linux-x64': { tried: true },
    'linux-x64-musl': { tried: true, note: 'the same program, which needs no C library' },
    'linux-arm64': { tried: true, note: NEEDS },
    'linux-arm64-musl': { tried: true, note: NEEDS },
    'macos-x64': none('macos-x64'),
    'macos-arm64': none('macos-arm64'),
    'windows-x64': none('windows-x64'),
    'windows-arm64': none('windows-arm64'),
  },
  lacks: (system, machine) => {
    if (!system) return 'Duoryn has no native form for this machine'
    if (machine === system || (machine && COMPILES_ON.has(machine))) return undefined
    return `its program is not tried yet when ${machine ?? 'another system'} compiles it`
  },
  open: async (use) => (await import('../duo.ts')).openDuoryn(use),
  program: async (config, forms) =>
    (await import('../duo-server-program.ts')).duorynProgram(config, forms),
}
