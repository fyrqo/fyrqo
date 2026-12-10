/**
 * Wrangler and `@cloudflare/workers-types` are the app's own dev dependencies, never fyrqo's (RFC 0013): found from
 * the app's root, never bundled, and the build works (untyped, without dev bindings) when they are missing.
 */
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** An installed package: its folder and version. */
export interface FoundPackage {
  dir: string
  version: string
}

/** Finds `name` as the app at `root` would import it. */
export function findPackage(name: string, root: string): FoundPackage | undefined {
  try {
    const file = Bun.resolveSync(`${name}/package.json`, root)
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
    return { dir: dirname(file), version: String(pkg.version ?? '') }
  } catch {
    return undefined
  }
}

/** What Wrangler's `getPlatformProxy()` returns (the parts Fyrqo uses). */
export interface PlatformProxy {
  env: Record<string, unknown>
  cf: unknown
  dispose: () => Promise<void>
}

/** Wrangler's `getPlatformProxy()` options (https://developers.cloudflare.com/workers/wrangler/api/#getplatformproxy). */
export interface PlatformProxyOptions {
  configPath?: string
  environment?: string
  persist?: boolean | { path: string }
}

/** Loads Wrangler's Node API from the app's dependencies. */
export async function loadWrangler(
  root: string,
): Promise<
  { getPlatformProxy: (options: PlatformProxyOptions) => Promise<PlatformProxy> } | undefined
> {
  let entry: string
  try {
    entry = Bun.resolveSync('wrangler', root)
  } catch {
    return undefined
  }
  const mod = (await import(entry)) as { getPlatformProxy?: unknown }
  if (typeof mod.getPlatformProxy !== 'function') return undefined
  return {
    getPlatformProxy: mod.getPlatformProxy as (
      options: PlatformProxyOptions,
    ) => Promise<PlatformProxy>,
  }
}
