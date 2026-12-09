/**
 * `fyrqo/cloudflare`: helpers for `src/worker.ts` on Cloudflare Workers (queue, cron and Durable
 * Object code). `platformContext(env, ctx)` gives the same `ctx.kv` / `ctx.db` loaders get.
 */
export type { PlatformContext } from '@fyrqo/adapter-cloudflare/runtime'
export { platformContext } from '@fyrqo/adapter-cloudflare/runtime'
