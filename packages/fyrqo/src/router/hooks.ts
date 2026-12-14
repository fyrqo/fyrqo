/**
 * Before and after hooks (RFC 0019 §6): plain functions, exported as `before` and `after` from `src/hooks.ts`
 * (every request), a layout (every route below it), a page or endpoint, or given to one method in `route()`.
 */
import type { After, Before, Locals, RequestContext } from './types.ts'

/** What a hook was given: a context (`before`) or `{ ctx, response }` (`after`). */
function contextOf(input: unknown): RequestContext | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const inner: unknown = Reflect.get(input, 'ctx')
  const ctx = typeof inner === 'object' && inner !== null ? inner : input
  return isContext(ctx) ? ctx : undefined
}
const isContext = (v: object): v is RequestContext =>
  typeof Reflect.get(v, 'defer') === 'function' && 'request' in v

/**
 * Runs a hook after the response has been sent, never delaying it: `after = [background(audit)]`. Its failures go
 * to `handleError`. An `after` hook run this way sees the response's status and headers, not its body.
 */
export function background<A extends unknown[]>(
  hook: (...args: A) => unknown,
): (...args: A) => undefined {
  return (...args) => {
    const ctx = contextOf(args[0])
    if (!ctx) throw new TypeError('background(): the hook was not given a request context')
    ctx.defer(() => hook(...args))
    return undefined
  }
}

/** Combines `before` hooks into one, run in order; the first that answers ends it. */
export function sequence(...hooks: Before[]): Before {
  return async (ctx) => {
    const added: Partial<Locals> = {}
    for (const hook of hooks) {
      const out = await hook(ctx)
      if (out instanceof Response) return out
      if (hasLocals(out)) Object.assign(added, out.locals)
    }
    return { locals: added }
  }
}

const hasLocals = (v: unknown): v is { locals: Partial<Locals> } =>
  typeof v === 'object' && v !== null && !(v instanceof Response) && 'locals' in v

/** Runs `before` hooks in order: the first `Response` is the answer; `{ locals }` is added to `ctx.locals`. */
export async function runBefore(
  hooks: readonly Before[],
  ctx: RequestContext,
): Promise<Response | undefined> {
  for (const hook of hooks) {
    const out = await hook(ctx)
    if (out instanceof Response) return out
    if (hasLocals(out)) Object.assign(ctx.locals, out.locals)
  }
  return undefined
}

/** Runs `after` hooks, last first: each may return a replacement for the response. */
export async function runAfter(
  hooks: readonly After[],
  ctx: RequestContext,
  response: Response,
): Promise<Response> {
  let current = response
  for (let i = hooks.length - 1; i >= 0; i--) {
    const out = await hooks[i]?.({ ctx, response: current })
    if (out instanceof Response) current = out
  }
  return current
}
