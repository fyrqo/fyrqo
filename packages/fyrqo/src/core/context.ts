import { getOwner, Owner, runWithOwner } from './reactive.ts'

export interface Context<T> {
  readonly id: symbol
  readonly defaultValue: T
}

/** Creates a context with a default value used when no provider is found. */
export function createContext<T>(defaultValue: T, name = 'context'): Context<T> {
  return { id: Symbol(name), defaultValue }
}

/** Reads the nearest provided value for `ctx`, walking up the ownership tree. */
export function useContext<T>(ctx: Context<T>): T {
  for (let o = getOwner(); o; o = o.owner) {
    if (o.context?.has(ctx.id)) return o.context.get(ctx.id) as T
  }
  return ctx.defaultValue
}

/** Runs `fn` in a new scope where `ctx` resolves to `value`. */
// `NoInfer`: the value is checked against the context's type, not widened into it.
export function provide<T, R>(ctx: Context<T>, value: NoInfer<T>, fn: () => R): R {
  const scope = new Owner(getOwner())
  scope.context = new Map([[ctx.id, value]])
  return runWithOwner(scope, fn)
}
