/**
 * The code of Fyrqo's built-in plugins on the server (RFC 0031 §1): `cors()`, `rateLimit()`, `cache()`'s CDN purge,
 * `etag()`, `securityHeaders()`, `sessions()` and `idempotency()`. The handler holds none of it: the server entry the build writes passes in the
 * parts the app uses (`createAppHandler({ …, builtins })`), so an app without them bundles none of their code.
 * `createHandler` passes every part, for apps made by hand.
 *
 * Each part runs at the place in the request the built-in always had (CORS preflights before routing, the 429
 * before the 401, …): its slot is the handler's, chosen by the built-in's name, and only this code runs there.
 * A plugin of the app's runs where every plugin does, after the 413 and before the guards.
 */
import type { cdnCode } from './cdn.ts'
import type { corsCode } from './cors.ts'
import type { etagCode } from './etag.ts'
import type { rateLimitCode } from './rate-limit.ts'
import type { securityCode } from './security.ts'

/** Fyrqo's built-in plugins (`fyrqo/plugins`), by name: names no plugin of `definePlugin()` may take. */
export const BUILTIN_PLUGINS = [
  'cors',
  'rateLimit',
  'cache',
  'compression',
  'etag',
  'securityHeaders',
  'sessions',
  'idempotency',
  'openapi',
  'apiDocs',
  'health',
  'metrics',
  'profile',
  'telemetry',
  'logs',
  'requestId',
] as const

/** The name of one of Fyrqo's built-in plugins. */
export type BuiltinPluginName = (typeof BUILTIN_PLUGINS)[number]

/** Whether `name` is a built-in plugin's. */
export const isBuiltinName = (name: string): name is BuiltinPluginName =>
  BUILTIN_PLUGINS.some((n) => n === name)

/** The built-in plugins' code a handler is made with: each part only when the app uses it. */
export interface BuiltinCode {
  sessions?: typeof import('./session.ts').sessionsCode | undefined
  idempotency?: typeof import('./idempotency.ts').idempotencyCode | undefined
  idempotencyTtl?: number | undefined
  cors?: typeof corsCode | undefined
  rateLimit?: typeof rateLimitCode | undefined
  /** The CDN purge of `cache({ cdn })` (`app.cdn`). */
  cache?: typeof cdnCode | undefined
  etag?: typeof etagCode | undefined
  securityHeaders?: typeof securityCode | undefined
}

/** A part the options ask for and the handler was made without: a build would have passed it. */
export function missingBuiltin(name: keyof BuiltinCode, option: string): Error {
  return new Error(
    `[fyrqo] \`${option}\` is set, but the handler was made without the ${name}() plugin's code: pass \`builtins: { ${name} }\` to createAppHandler, or use createHandler`,
  )
}
