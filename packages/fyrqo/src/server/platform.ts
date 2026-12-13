/**
 * Reading what the host passed as the platform (`env`, `clientAddress`, `requestId`, `trace`…): its shape depends
 * on the host (Fyrqo's server, a Worker, a test), so every read goes through here, typed, without casts.
 */

/** Whether `o` is an object whose fields can be read. */
export function isRecord(o: unknown): o is Record<string, unknown> {
  return typeof o === 'object' && o !== null
}

/** A field of an object the host passed, or `undefined`. */
export function field(o: unknown, key: string): unknown {
  return isRecord(o) ? o[key] : undefined
}

/** The host's `env` bindings on a platform, or `undefined` when it has none. */
export function platformEnv(platform: unknown): Record<string, unknown> | undefined {
  const env = field(platform, 'env')
  return isRecord(env) ? env : undefined
}
