import { ASYNC_CONTEXT_KEY } from '#config/keys-server'

/** A value carried across `await` within one call: AsyncLocalStorage, where the runtime has it. */
export interface AsyncContext<T> {
  run<R>(value: T, fn: () => R): R
  run<R, A>(value: T, fn: (given: A) => R, given: A): R
  getStore(): T | undefined
}

/**
 * An AsyncLocalStorage where the runtime has one (Bun, Node 22+, Deno, Cloudflare with `nodejs_compat`), reached
 * through `process.getBuiltinModule` so server code imports no Node module; `null` elsewhere. A host may have a quicker
 * one of its own (`ASYNC_CONTEXT_KEY`).
 */
export function asyncContext<T>(): AsyncContext<T> | null {
  try {
    const own = (globalThis as { [ASYNC_CONTEXT_KEY]?: () => AsyncContext<T> })[ASYNC_CONTEXT_KEY]
    if (own) return own()
    const p = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    const hooks = p?.getBuiltinModule?.('node:async_hooks') as
      | { AsyncLocalStorage: new () => AsyncContext<T> }
      | undefined
    return hooks ? new hooks.AsyncLocalStorage() : null
  } catch {
    return null
  }
}
