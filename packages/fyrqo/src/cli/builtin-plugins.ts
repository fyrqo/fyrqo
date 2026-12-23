/**
 * `fyrqo/plugins`: Fyrqo's built-in plugins (RFC 0031 §1), listed in `plugins` of `fyrqo.config.ts`. Each one's
 * code is in the server bundle and the Rust binary only when it is listed.
 *
 *   import { cors, etag, securityHeaders } from 'fyrqo/plugins'
 *   export default defineConfig({ plugins: [cors({ origins: ['https://app.example.com'] }), etag()] })
 */
export type { BuiltinPlugin, CachePluginOptions } from '#server/builtin-plugins'
export {
  cache,
  compression,
  cors,
  etag,
  rateLimit,
  securityHeaders,
} from '#server/builtin-plugins'

import { type BuiltinPlugin, builtin } from '#server/builtin-plugins'
import type { SessionOptions } from '#spec'
import type { ApiConfig, ServerOptions } from './config.ts'

type Settings<Key extends keyof ServerOptions> = Exclude<ServerOptions[Key], boolean | undefined>

/** Enable encrypted cookie or KV-backed sessions. The key comes from the environment named by `secretEnv`. */
export function sessions(options: SessionOptions = {}): BuiltinPlugin<'sessions', SessionOptions> {
  return builtin('sessions', options)
}

/** Include idempotency support and set the default retention in seconds for routes that export `idempotent`. */
export function idempotency(
  options: { ttl?: number } = {},
): BuiltinPlugin<'idempotency', { ttl?: number }> {
  return builtin('idempotency', options)
}

/**
 * Generate the OpenAPI document and serve it unless `serve` is off. `enabled` may vary by stage. No guard and no
 * `before` hook runs for it: check `ctx.url.pathname` in `handle` if it needs auth.
 */
export function openapi(
  options: NonNullable<ApiConfig['openapi']> = {},
): BuiltinPlugin<'openapi', NonNullable<ApiConfig['openapi']>> {
  return builtin('openapi', options)
}

/**
 * Serve the API reference page. `enabled` and `tryIt` can be set per stage. No guard and no `before` hook runs for it:
 * check `ctx.url.pathname` in `handle` if it needs auth.
 */
export function apiDocs(
  options: NonNullable<ApiConfig['docs']> = {},
): BuiltinPlugin<'apiDocs', NonNullable<ApiConfig['docs']>> {
  return builtin('apiDocs', options)
}

/** Enable liveness and readiness probes. */
export function health(
  options: Settings<'health'> = {},
): BuiltinPlugin<'health', Settings<'health'>> {
  return builtin('health', options)
}

/** Serve request metrics in Prometheus format. */
export function metrics(
  options: Settings<'metrics'> = {},
): BuiltinPlugin<'metrics', Settings<'metrics'>> {
  return builtin('metrics', options)
}

/** Enable memory readings, authenticated profiling and optional slow request logs. */
export function profile(
  options: Settings<'profile'> = {},
): BuiltinPlugin<'profile', Settings<'profile'>> {
  return builtin('profile', options)
}

/** Export traces and metrics to an OTLP collector. Keep credentials in the runtime environment. */
export function telemetry(
  options: Settings<'telemetry'> = {},
): BuiltinPlugin<'telemetry', Settings<'telemetry'>> {
  return builtin('telemetry', options)
}

/** Write access logs, with built-in and optional additional query redaction. */
export function logs(options: Settings<'logs'> = {}): BuiltinPlugin<'logs', Settings<'logs'>> {
  return builtin('logs', options)
}

/** Give each request an id, trusting an incoming id only behind a trusted proxy. */
export function requestId(
  options: Settings<'requestId'> = {},
): BuiltinPlugin<'requestId', Settings<'requestId'>> {
  return builtin('requestId', options)
}
