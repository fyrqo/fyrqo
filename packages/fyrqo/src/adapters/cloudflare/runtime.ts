/**
 * Runs inside the Worker (web-standard code only). `platformContext(env, ctx)` gives queue, cron
 * and Durable Object code in `src/worker.ts` the same `ctx.kv` / `ctx.db` loaders get, from the
 * app's `data` options, which the generated Worker entry hands over with `configure()`.
 */
import { CLOUDFLARE_OPTIONS_KEY } from '#config/keys'
import { createData, type Database, type DataOptions, type KvStore } from '#data'

interface Options {
  data?: DataOptions
}

/** Called by the generated Worker entry with the build's app options. */
export function configure(options: Options): void {
  Reflect.set(globalThis, CLOUDFLARE_OPTIONS_KEY, options)
}

/** What `platformContext` returns: the stores loaders get, and the platform they came from. */
export interface PlatformContext<E, C> {
  kv: KvStore
  db: Database
  platform: { env: E; ctx: C }
}

/** `ctx.kv`, `ctx.db` and `ctx.platform` for Worker code outside a request (queue, scheduled, Durable Objects). */
export function platformContext<E extends object, C = undefined>(
  env: E,
  ctx?: C,
): PlatformContext<E, C> {
  const options = ((globalThis as Record<symbol, unknown>)[CLOUDFLARE_OPTIONS_KEY] ?? {}) as Options
  const { kv, db } = createData(options.data, () => env as Record<string, unknown>)
  return { kv, db, platform: { env, ctx: ctx as C } }
}
