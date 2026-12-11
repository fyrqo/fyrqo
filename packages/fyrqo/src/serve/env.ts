import { readEnv } from '#config'
import type { ServeOptions } from './types.ts'

/**
 * The required variables (`requiredEnv`, from `env.server` in the config) that are unset or empty: neither an
 * `env` binding nor in the process environment.
 */
export function missingEnv(options: ServeOptions): string[] {
  const bindings = options.env ?? {}
  return (options.requiredEnv ?? []).filter((name) => {
    const value = bindings[name] ?? readEnv(name)
    return value === undefined || value === null || value === ''
  })
}

/** What a server refuses to start with: every missing variable at once. The Rust server says the same. */
export function missingEnvMessage(names: readonly string[]): string {
  return `[fyrqo] Missing required environment variables: ${names.join(', ')}. Set them where the server runs, or remove \`required\` from \`env.server\` in fyrqo.config.ts.`
}

/** Throws when a required variable is missing: at start, not at the first request that needs it. */
export function assertEnv(options: ServeOptions): void {
  const missing = missingEnv(options)
  if (missing.length > 0) throw new Error(missingEnvMessage(missing))
}
