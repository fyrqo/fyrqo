/**
 * Fyrqo's built-in plugins (`fyrqo/plugins`, RFC 0031 §1): `cors`, `rateLimit`, `cache`, `compression`, `etag` and
 * `securityHeaders`. Each is a plugin the app lists in `plugins`, with today's options of the config key it replaces.
 *
 * A built-in carries options, never code: the build turns its options into the server's (both runtimes read the
 * same JSON) and adds the built-in's code to the server bundle and its Cargo feature to the Rust binary, only when it
 * is listed (or its old config key is set). Its code runs at the built-in's own place in the request (the CORS
 * preflight before routing, the 429 before the 401, …), which only Fyrqo's code can take: `definePlugin()` refuses
 * these names, and a plugin named like one never runs hooks.
 */
import type { SecurityConfig } from '#config/headers'
import type { PluginTypes } from '#router'
import type { CompressionOptions } from '#serve/types'
import type * as Spec from '#spec'
import type { BuiltinPluginName } from './builtins.ts'

/**
 * A built-in plugin: its name and its options (JSON). It adds no `ctx` values (an empty `derive`, so the other plugins'
 * values stay typed next to it) and no rule key of its own.
 */
export interface BuiltinPlugin<N extends BuiltinPluginName = BuiltinPluginName, O = unknown>
  extends PluginTypes<never, Record<never, never>, never> {
  readonly name: N
  /** Its options, as the config key it replaces takes them. */
  readonly options: O
}

/** What `cache()` takes: `app.cache` (the response cache of routes with `revalidate`) and `app.cdn`. */
export interface CachePluginOptions {
  /** Where cached responses live: `memory` (default, per instance) or `cloudflare-kv` (shared, on Workers). */
  store?: Spec.CacheStoreOptions
  /** Responses kept by the default in-memory cache. */
  maxEntries?: number
  /** Hosts `revalidatePath` remembers for a custom cache store without `keys()` (TS runtime). */
  maxHosts?: number
  /** Purging a CDN by tag: `revalidateTag()` drops the host's copies too. */
  cdn?: Spec.CdnOptions
}

const builtin = <N extends BuiltinPluginName, O>(name: N, options: O): BuiltinPlugin<N, O> =>
  Object.freeze({ name, options })

/**
 * Cross-origin access for browsers on other origins (`backend.cors` before): `cors({ origins: ['https://app.example.com'] })`.
 * A route's `rules.cors` goes over it, as before.
 */
export function cors(options: Spec.CorsOptions): BuiltinPlugin<'cors', Spec.CorsOptions> {
  return builtin('cors', options)
}

/**
 * Rate limits by path (`app.rateLimit` before), counted in `ctx.kv`: `rateLimit({ '/api/*': { limit: 100, window: 60 } })`.
 * A route's `rules.rateLimit` adds its own, as before; `rateLimit()` lists none by path.
 */
export function rateLimit(
  paths: Record<string, Spec.RateLimitRule> = {},
): BuiltinPlugin<'rateLimit', Record<string, Spec.RateLimitRule>> {
  return builtin('rateLimit', paths)
}

/**
 * The response cache's store and bounds (`app.cache` before) and CDN purge by tag (`app.cdn` before):
 * `cache({ store: { driver: 'cloudflare-kv', binding: 'KV' }, cdn: { host: 'cloudflare' } })`. Routes with
 * `revalidate` are cached without it, in memory, as before.
 */
export function cache(
  options: CachePluginOptions = {},
): BuiltinPlugin<'cache', CachePluginOptions> {
  return builtin('cache', options)
}

/**
 * Compression of text answers by the production server (`server.compression` before): `compression()`, or
 * `compression({ encodings: ['br', 'gzip'], minBytes: 1024 })`.
 */
export function compression(
  options: CompressionOptions = {},
): BuiltinPlugin<'compression', CompressionOptions> {
  return builtin('compression', options)
}

/** A weak `ETag` on pages and `json()` answers, and 304s (`app.etag: true` before): `etag()`. */
export function etag(): BuiltinPlugin<'etag', Record<never, never>> {
  return builtin('etag', {})
}

/**
 * Security headers (`security` before): the CSP with the hashes of Fyrqo's inline scripts, nonces, SRI, Trusted
 * Types, HSTS, framing, COOP, CORP, `Permissions-Policy` and change reports. `securityHeaders({ preset: 'strict' })`.
 */
export function securityHeaders(
  options: SecurityConfig = {},
): BuiltinPlugin<'securityHeaders', SecurityConfig> {
  return builtin('securityHeaders', options)
}
