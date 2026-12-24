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

/** The process environment's holders: `process` (Node, Bun) and `Deno`, where they exist. */
const host = globalThis as {
  process?: { env?: Record<string, string | undefined> }
  Deno?: { env?: { get(n: string): string | undefined; toObject(): Record<string, string> } }
}

/** Reads an environment variable on any runtime (Node, Bun, Deno), or `undefined`. */
export function readEnv(name: string): string | undefined {
  const g = host
  try {
    return g.process?.env?.[name] ?? g.Deno?.env?.get(name)
  } catch {
    // Deno without --allow-env
    return undefined
  }
}

/**
 * Stops at one of a server's `options` after the `--`, where the app's own go. A package manager may have written the
 * `--`: `pnpm start -- --exclude /admin` would serve what it should leave out.
 */
export function checkOwnArgs(argv: readonly string[], options: readonly string[]): void {
  const end = argv.indexOf('--')
  const own = end < 0 ? [] : argv.slice(end).map((arg) => arg.split('=', 1)[0])
  const late = options.find((name) => own.includes(name))
  if (late)
    throw new Error(
      `[fyrqo] ${late} stands after \`--\`, where only the app's own options go: write it before the \`--\``,
    )
}

/** Every environment variable of the process (Node, Bun, Deno), or none where there is no process (Workers). */
export function processEnv(): Record<string, string> {
  const g = host
  try {
    const env = g.process?.env
    if (env) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v
      return out
    }
    return g.Deno?.env?.toObject() ?? {}
  } catch {
    // Deno without --allow-env
    return {}
  }
}
