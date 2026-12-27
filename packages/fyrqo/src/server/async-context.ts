/** A value carried across `await` within one call: AsyncLocalStorage, where the runtime has it. */
export interface AsyncContext<T> {
  run<R>(value: T, fn: () => R): R
  run<R, A>(value: T, fn: (given: A) => R, given: A): R
  getStore(): T | undefined
}

/**
 * An AsyncLocalStorage where the runtime has one (Bun, Node 22+, Deno, Cloudflare with `nodejs_compat`), reached
 * through `process.getBuiltinModule` so server code imports no Node module; `null` elsewhere.
 */
export function asyncContext<T>(): AsyncContext<T> | null {
  try {
    const p = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
    const hooks = p?.getBuiltinModule?.('node:async_hooks') as
      | { AsyncLocalStorage: new () => AsyncContext<T> }
      | undefined
    return hooks ? new hooks.AsyncLocalStorage() : null
  } catch {
    return null
  }
}
