/**
 * What `AsyncLocalStorage` does, for the Deno host. Deno's own keeps each value in a `WeakMap`, and what is in one
 * outlives V8's collections of young objects: every request, with all it made, stayed until one of old objects, which
 * took a quarter of a small answer's time and stopped the server for milliseconds. This one keeps the value in the async
 * context itself, beside those of Deno's own.
 *
 * It uses two functions of Deno's core. They are no public ones, so the start tries whether they do what this needs, and
 * without them the server has Deno's `AsyncLocalStorage`, as before.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { hasMethods, isRecord } from '#config/guards'
import { ASYNC_CONTEXT_KEY } from '#config/keys-server'

/** V8's value that goes along with every `await` and callback: Deno's is a plain object, with a field for each storage. */
interface Core {
  getAsyncContext(): unknown
  setAsyncContext(mapping: unknown): void
}

const isCore = (v: unknown): v is Core => hasMethods(v, 'getAsyncContext', 'setAsyncContext')

function core(): Core | undefined {
  const deno: unknown = Reflect.get(globalThis, 'Deno')
  if (!isRecord(deno) || typeof deno.internal !== 'symbol') return undefined
  const internal: unknown = Reflect.get(deno, deno.internal)
  return isRecord(internal) && isCore(internal.core) ? internal.core : undefined
}

let made = 0

class DenoContext {
  readonly #core: Core
  readonly #field = `fyrqo:${made++}`

  constructor(own: Core) {
    this.#core = own
  }
  run(value: unknown, fn: (given: unknown) => unknown, given?: unknown): unknown {
    const before = this.#core.getAsyncContext()
    this.#core.setAsyncContext(Object.assign(Object.create(null), before, { [this.#field]: value }))
    try {
      return fn(given)
    } finally {
      this.#core.setAsyncContext(before)
    }
  }
  getStore(): unknown {
    const now = this.#core.getAsyncContext()
    return isRecord(now) ? now[this.#field] : undefined
  }
}

/** Whether one of these and Deno's own keep their values inside of each other, and leave nothing behind. */
function works(own: Core): boolean {
  const before = own.getAsyncContext()
  const [ours, denos] = [new DenoContext(own), new AsyncLocalStorage<number>()]
  const both = (): boolean => ours.getStore() === 1 && denos.getStore() === 2
  try {
    return (
      ours.run(1, () => denos.run(2, both)) === true &&
      denos.run(2, () => ours.run(1, both)) === true &&
      ours.getStore() === undefined &&
      denos.getStore() === undefined &&
      own.getAsyncContext() === before
    )
  } catch {
    return false
  }
}

/** Gives the app's server modules, which load after this, the storage of this file. Returns whether it can. */
export function useDenoContext(own = core()): boolean {
  if (!own || !works(own)) return false
  Reflect.set(globalThis, ASYNC_CONTEXT_KEY, () => new DenoContext(own))
  return true
}
