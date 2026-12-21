/** Validate the optional built-ins selected for each app. */
import { ETAG } from '#config/defaults'
import { wantsNonce } from '#config/headers'
import type { App } from './app-types.ts'
import { type BuiltinCode, missingBuiltin } from './builtins.ts'

/**
 * The built-in plugins' code the handler was made with, checked against the options: an option set without its code
 * is an error now, never a feature quietly off.
 */
export function builtinCode(app: App): BuiltinCode {
  const code = app.builtins ?? {}
  const o = app.options
  // Access and limits refuse to start without their code; ETags and CDN purge are off, with a warning.
  const need = (name: keyof BuiltinCode, option: string, set: unknown, security = true): void => {
    if (!set || code[name]) return
    const missing = missingBuiltin(name, option)
    if (security) throw missing
    console.warn(`${missing.message}; it is off`)
  }
  need('sessions', 'session', o?.session)
  need('cors', 'cors', o?.cors)
  need('rateLimit', 'rateLimit', o?.rateLimit)
  need('cache', 'cdn', o?.cdn && !o.dev, false)
  need('etag', 'etag', o?.etag ?? ETAG, false)
  need('securityHeaders', 'securityReport', o?.securityReport)
  need('securityHeaders', 'headers (a CSP nonce)', wantsNonce(o?.headers ?? []))
  return code
}

/**
 * The rate limiter, for a request whose rules have one. A route's `rateLimit` the build did not see (the handler was
 * made without the code) refuses the request: a limit is never skipped.
 */
export function rateLimiter(code: BuiltinCode): NonNullable<BuiltinCode['rateLimit']> {
  if (code.rateLimit) return code.rateLimit
  throw missingBuiltin('rateLimit', 'rules.rateLimit')
}
