/**
 * Before and after hooks (RFC 0019 §6): plain functions, exported as `before` and `after` from `src/hooks.ts`
 * (every request), a layout (every route below it), a page or endpoint, or given to one method in `route()`.
 */

import { firstOf, given, type Maybe, whenHere } from '#config/maybe'
import { beforeAnswer, unlessError } from './answers.ts'
import type { PluginValues } from './plugins.ts'
import type {
  After,
  Before,
  HookLocals,
  HookRequestContext,
  Locals,
  RequestContext,
  RouteLocals,
} from './types.ts'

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

/**
 * Combines `before` hooks into one, run in order; the first that answers ends it. Each sees on `ctx.locals` what those
 * before it returned, as in a list. The `locals` they return are typed on the result as they are on each.
 */
export function sequence<H extends Before[]>(
  ...hooks: H
): (ctx: HookRequestContext) => Promise<Response | { locals: HookLocals<H[number]> }>
// Typed above: what the hooks return is only known per call.
export function sequence(...hooks: Before[]): (ctx: HookRequestContext) => Promise<unknown> {
  return async (ctx) => {
    const added: Partial<Locals> = {}
    for (const hook of hooks) {
      const returned = await hook(ctx)
      const answer = beforeAnswer(returned, ctx.locals)
      if (answer) return answer
      beforeAnswer(returned, added)
    }
    // Who runs this one adds them again, as the `locals` of one hook: as they are now, since a later hook may have
    // changed one of them, or taken it away.
    const now = Object.entries(ctx.locals).filter(([field]) => Object.hasOwn(added, field))
    return { locals: Object.fromEntries(now) }
  }
}

/**
 * A request's `locals`: empty (or `seed`) until its `before` hooks run, and typed as they leave it (`RouteLocals`:
 * what the hooks return). The one place the framework states what its hooks will have added.
 */
export function requestLocals(seed?: Record<string, unknown>): RouteLocals
export function requestLocals(seed?: Record<string, unknown>): Record<string, unknown> {
  return seed ? { ...seed } : {}
}

/**
 * A request's context typed with what the plugins' `derive` adds (`PluginValues`), the way `requestLocals` types
 * `locals`: the one place the framework states it. The values are on it once the plugins ran, before any hook, guard,
 * loader or handler reads them. Channel connections and the error page of a URL no route matched run no plugin.
 */
export function withPluginValues<C extends object>(ctx: C): C & PluginValues
export function withPluginValues(ctx: object): object {
  return ctx
}

const hasRoute = (ctx: RequestContext): ctx is HookRequestContext => ctx.route.id !== null

/** `ctx` as hooks get it: past routing, with `ctx.route.id`. */
export function routed(ctx: RequestContext): HookRequestContext {
  if (hasRoute(ctx)) return ctx
  throw new TypeError('hooks run for a matched route: this context has no `route.id`')
}

/** `runBefore`, without a promise when no hook makes one. */
export const passBefore = (
  hooks: readonly Before[],
  ctx: HookRequestContext,
): Maybe<Response | undefined> =>
  firstOf(hooks, (hook) => given(hook(ctx), (returned) => beforeAnswer(returned, ctx.locals)))

/**
 * Runs `before` hooks in order: the first `Response` is the answer, a returned `error()` is thrown, and `{ locals }`
 * is added to `ctx.locals`.
 */
export async function runBefore(
  hooks: readonly Before[],
  ctx: HookRequestContext,
): Promise<Response | undefined> {
  return passBefore(hooks, ctx)
}

/** `runAfter`, without a promise when no hook makes one. */
export function passAfter(
  hooks: readonly After[],
  ctx: HookRequestContext,
  response: Response,
): Maybe<Response> {
  let current = response
  const ran = firstOf([...hooks].reverse(), (hook) =>
    given(hook({ ctx, response: current }), (returned): undefined => {
      const out: unknown = unlessError(returned)
      if (out instanceof Response) current = out
    }),
  )
  return whenHere(ran, () => current)
}

/** Runs `after` hooks, last first: each may return a replacement for the response (a returned `error()` is thrown). */
export async function runAfter(
  hooks: readonly After[],
  ctx: HookRequestContext,
  response: Response,
): Promise<Response> {
  return passAfter(hooks, ctx, response)
}
