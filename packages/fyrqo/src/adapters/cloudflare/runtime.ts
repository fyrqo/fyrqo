/**
 * Runs inside the Worker (web-standard code only). `platformContext(env, ctx)` gives queue, cron
 * and Durable Object code in `src/worker.ts` the same `ctx.kv` / `ctx.db` loaders get, from the
 * app's `data` options, which the generated Worker entry hands over with `configure()`.
 */
import { CLOUDFLARE_OPTIONS_KEY } from '#config/keys'
import { createData, type DataOptions, type Drivers } from '#data'
import { type AppDatabase, type AppDbs, type AppKv, type AppKvs, contextStores } from '#router'

interface Options {
  data?: DataOptions
  /** `drivers` in src/hooks.ts. */
  drivers?: Drivers
}

/** Called by the generated Worker entry with the build's app options. */
export function configure(options: Options): void {
  Reflect.set(globalThis, CLOUDFLARE_OPTIONS_KEY, options)
}

/** What `platformContext` returns: the stores loaders get, and the platform they came from. */
export interface PlatformContext<E, C> {
  kv: AppKv
  db: AppDatabase
  kvs: AppKvs
  dbs: AppDbs
  platform: { env: E; ctx: C }
}

/** `ctx.kv`, `ctx.db`, the named stores and `ctx.platform` for Worker code outside a request (queue, scheduled, Durable Objects). */
export function platformContext<E extends object, C = undefined>(
  env: E,
  ctx?: C,
): PlatformContext<E, C> {
  const options = ((globalThis as Record<symbol, unknown>)[CLOUDFLARE_OPTIONS_KEY] ?? {}) as Options
  const { kv, db, kvs, dbs } = contextStores(
    createData(options.data, () => env as Record<string, unknown>, options.drivers),
  )
  return { kv, db, kvs, dbs, platform: { env, ctx: ctx as C } }
}
