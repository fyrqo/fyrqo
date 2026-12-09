/**
 * `fyrqo dev` on Cloudflare (RFC 0003 §3): real local bindings (KV, D1, R2, queues, vars,
 * secrets…) from the app's Wrangler config through Wrangler's `getPlatformProxy()`, the same
 * simulators `wrangler dev` uses, with data kept in `.wrangler/state`.
 */
import { dirname, join, resolve } from 'node:path'
import { CLOUDFLARE_CONFIG_FILES } from '@fyrqo/config/defaults'
import { findConfigFile, readAppConfig } from './config.ts'
import { loadWrangler } from './wrangler.ts'

/** What the dev server hands the adapter. */
export interface DevPlatformContext {
  root: string
  /** The app's sources, where `src/worker.ts` lives. Default `<root>/src`. */
  srcDir?: string
  log: (message: string) => void
}

/** A running dev platform. The dev server keeps one across rebuilds. */
export interface DevPlatformHandle {
  /** Merged into every request's `platform` (`env`, `ctx`, `cf`). */
  platform: Record<string, unknown>
  /** Files whose change replaces it with a fresh one. */
  files: string[]
  /** Stops it, after the `waitUntil` work it was handed. */
  dispose: () => Promise<void>
}

/**
 * `ctx` for dev requests. The proxy's own `waitUntil` does nothing, which would drop ISR's
 * background renders: this one keeps each promise until `settle()` and logs a rejection.
 */
export function devExecutionContext(): {
  ctx: { waitUntil: (p: Promise<unknown>) => void; passThroughOnException: () => void }
  settle: () => Promise<void>
} {
  const pending = new Set<Promise<unknown>>()
  return {
    ctx: {
      waitUntil(promise) {
        const p = Promise.resolve(promise).catch((e: unknown) =>
          console.error('[fyrqo] waitUntil:', e),
        )
        pending.add(p)
        void p.finally(() => pending.delete(p))
      },
      passThroughOnException() {},
    },
    settle: async () => {
      await Promise.allSettled([...pending])
    },
  }
}

let warned = false

/** Starts local bindings for the app's Wrangler config (none without a config or wrangler). */
export async function startDevPlatform(
  ctx: DevPlatformContext,
  options: { config?: string | undefined; env?: string | undefined; persist: boolean | string },
): Promise<DevPlatformHandle | undefined> {
  const file = findConfigFile(ctx.root, options.config)
  const none = (files: string[]): DevPlatformHandle => ({
    platform: {},
    files,
    dispose: async () => {},
  })
  // No config yet: watch for one to appear.
  if (!file) return none(CLOUDFLARE_CONFIG_FILES.map((f) => join(ctx.root, f)))
  // Validates the file and the environment with Fyrqo's messages before Wrangler reads it.
  readAppConfig(ctx.root, { config: options.config, env: options.env })
  const wrangler = await loadWrangler(ctx.root)
  if (!wrangler) {
    if (!warned)
      ctx.log(
        'cloudflare: wrangler is not installed, so dev has no bindings (platform.env): bun add -d wrangler @cloudflare/workers-types',
      )
    warned = true
    return none([file])
  }
  const started = performance.now()
  // The app's own file, so `.dev.vars`, relative paths and `.wrangler/state` are where Wrangler
  // looks for them too (`wrangler d1 migrations apply --local` and dev see the same data).
  const proxy = await wrangler.getPlatformProxy({
    configPath: file,
    ...(options.env ? { environment: options.env } : {}),
    persist:
      typeof options.persist === 'string'
        ? { path: resolve(dirname(file), options.persist) }
        : options.persist,
  })
  const exec = devExecutionContext()
  const names = Object.keys(proxy.env)
  ctx.log(
    `cloudflare: ${names.length} binding${names.length === 1 ? '' : 's'} (${names.join(', ') || 'none'}) in ${Math.round(performance.now() - started)} ms`,
  )
  return {
    platform: { env: proxy.env, cf: proxy.cf, ctx: exec.ctx },
    files: [file],
    dispose: async () => {
      await exec.settle()
      await proxy.dispose()
    },
  }
}
