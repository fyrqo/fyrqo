/**
 * `fyrqo/cloudflare`: helpers for `src/worker.ts` on Cloudflare Workers (queue, cron and Durable
 * Object code). `platformContext(env, ctx)` gives the same `ctx.kv` / `ctx.db` loaders get.
 */
export type { PlatformContext } from '#adapters/cloudflare/runtime'
export { platformContext } from '#adapters/cloudflare/runtime'
