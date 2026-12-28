/** What a build is for, read from its config: the host, and the system of the server. */
import type { Adapter, Runtime } from '../config.ts'
import { isNative } from '../runtimes.ts'
import { HOSTS, type Host, type Place, WITHOUT_SYSTEM } from './matrix.ts'
import { type System, thisSystem } from './systems.ts'

/** Those parts of a config that decide it. */
interface Built {
  adapter?: Pick<Adapter, 'name' | 'serverTarget' | 'system'> | undefined
  backend: { runtime: Runtime; system?: System }
}

/** The hosts of Fyrqo's own adapters with the TypeScript runtime. A Tauri app has only the pages of that one. */
const ADAPTERS = new Map<string, Host>([
  ['fyrqo/adapters/bun', 'bun'],
  ['fyrqo/adapters/node', 'node'],
  ['fyrqo/adapters/deno', 'deno'],
  ['fyrqo/adapters/netlify', 'netlify'],
  ['fyrqo/adapters/aws-lambda', 'lambda'],
  ['fyrqo/adapters/cloudflare', 'cloudflare'],
  ['fyrqo/adapters/vercel', 'vercel'],
  ['fyrqo/adapters/static', 'static'],
  ['fyrqo/tauri', 'static'],
  ['fyrqo/extension', 'static'],
])

/** The host that a build is for. */
export function hostOf({ adapter, backend }: Built): Host {
  if (isNative(backend.runtime)) {
    if (adapter?.name === 'fyrqo/tauri') return 'tauri'
    if (adapter?.name === 'fyrqo/adapters/static') return 'static'
    return adapter?.serverTarget === 'browser' ? 'cloudflare-rust' : 'rust'
  }
  if (!adapter) return 'bun'
  return ADAPTERS.get(adapter.name) ?? (adapter.serverTarget === 'browser' ? 'edge' : 'other')
}

/** Whether what is deployed is files alone, every page of them made by the build: a static site, or an app window. */
export const isStatic = (built: Built): boolean => hostOf(built) === 'static'

/** Fails when the config names a system for a host that has its own. */
export function checkSystem(adapter: Adapter | undefined, backend: Built['backend']): void {
  const { system } = backend
  if (!system) return
  const host = hostOf({ adapter, backend })
  const own = adapter?.system
  if (WITHOUT_SYSTEM.has(host))
    throw new Error(
      `[fyrqo] ${HOSTS[host]}: a build for it has no system to choose. Leave out \`system: '${system}'\` (or \`--system\`).`,
    )
  if (own && own !== system)
    throw new Error(
      `[fyrqo] ${HOSTS[host]} runs on ${own}, not on ${system}: leave out \`system\` (or \`--system\`).`,
    )
}

/** What the server of a build runs on. */
export function placeOf(config: Built, machine: System | undefined = thisSystem()): Place {
  const host = hostOf(config)
  if (WITHOUT_SYSTEM.has(host)) return { host, machine }
  const said = config.backend.system
  const system = said ?? config.adapter?.system
  return { host, machine, system: system ?? machine, ...(system && !said ? { assumed: true } : {}) }
}

/** For the error of a page while it is made: this machine can't run what was compiled for another system. */
export const foreignPages =
  (config: Built) =>
  (error: unknown): never => {
    const system = foreignSystem(config)
    if (!system || !(error instanceof Error)) throw error
    throw new Error(
      `${error.message}. The server is for ${system}: a page that needs what is compiled for it can't be made on this machine. Build on ${system}, for example while its container image is made, or leave out \`prerender\` there.`,
      { cause: error },
    )
  }

/** The system a build was asked for when a program for it can't be started on this machine. */
export function foreignSystem({ backend: { system } }: Built): System | undefined {
  return system && system !== thisSystem() ? system : undefined
}
