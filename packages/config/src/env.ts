/** Where the code runs: `fyrqo dev`, `fyrqo preview`, or a deployment. */
export type Stage = 'dev' | 'preview' | 'production'

/** An option value, or one value per stage: `{ dev: true, production: false }`. */
export type Env<T> = T | { dev?: T; preview?: T; production?: T }

const STAGES = new Set(['dev', 'preview', 'production'])

/** Is `value` a per-stage object (only `dev` / `preview` / `production` keys)? */
export function isPerStage(
  value: unknown,
): value is { dev?: unknown; preview?: unknown; production?: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every((k) => STAGES.has(k))
}

/** The value for `stage`; a per-stage object without that stage gives `fallback`. */
export function resolveEnv<T>(value: Env<T> | undefined, stage: Stage, fallback: T): T
export function resolveEnv<T>(value: Env<T> | undefined, stage: Stage): T | undefined
export function resolveEnv<T>(
  value: Env<T> | undefined,
  stage: Stage,
  fallback?: T,
): T | undefined {
  if (value === undefined) return fallback
  if (isPerStage(value)) return (value as Record<Stage, T | undefined>)[stage] ?? fallback
  return value as T
}

/** Reads an environment variable on any runtime (Node, Bun, Deno), or `undefined`. */
export function readEnv(name: string): string | undefined {
  const g = globalThis as {
    process?: { env?: Record<string, string | undefined> }
    Deno?: { env?: { get(n: string): string | undefined } }
  }
  try {
    return g.process?.env?.[name] ?? g.Deno?.env?.get(name)
  } catch {
    // Deno without --allow-env
    return undefined
  }
}
