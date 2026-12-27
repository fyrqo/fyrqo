/**
 * Addresses without a route. Only an error page answers there, and what its layouts ask is asked as for a page in its
 * folder. So the rules such a page would have come first: its rate limits, each counted once, and `bodyLimit`. Its
 * `timeout` is the time there is to ask. Past one of them, nothing more is asked of the request, and it gets the error
 * page of a visitor nobody let in. The Rust runtime's is in `crates/fyrqo/src/app/access.rs`.
 */
import { type RequestContext, withPluginValues } from '#router'
import type { Access, Enter } from './access.ts'
import type { App, HookContext } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { NO_ROUTE, withRoute } from './context.ts'
import { fromThrown, type PageContext } from './pages.ts'
import type { HttpError } from './responses.ts'
import { applyLimits, limitsOf, unrouted } from './route-handler.ts'
import { bodyInput, limitBody, type RulesOf } from './rules.ts'

/**
 * Whether plugins may refuse a request: they run for routes only, so one to another address was not let in. A Rust half
 * may have hooks that the TypeScript half does not show, and the Rust runtime cannot tell either.
 */
const pluginsAsk = ({ plugins }: App): boolean =>
  plugins?.plugins.some((p) => p.derive ?? p.before ?? p.rust) === true

/** What the rules of a page say before anything is asked for it. */
function rulesFirst(
  app: App,
  code: BuiltinCode,
  rulesFor: RulesOf,
  ctx: RequestContext,
  headers: Headers,
  path: string,
): Enter {
  const counted = new Set<string>()
  return async (folder, at) => {
    const own = rulesFor(folder, 'page', path)
    const limits = limitsOf(app, code, own, path).filter(([name]) => !counted.has(name))
    for (const [name] of limits) counted.add(name)
    if (limits.length > 0) {
      const counts = new Headers()
      if (await applyLimits(code, limits, ctx, folder.id, counts)) return false
      for (const [name, value] of counts) headers.append(name, value)
    }
    if (own.bodyLimit !== undefined) {
      const limited = await limitBody(ctx.request, own.bodyLimit)
      if (!limited) return false
      ctx.request = limited
    }
    bodyInput(ctx.request)
    at.request = ctx.request
    return own.timeout === undefined ? {} : { timeout: own.timeout }
  }
}

/** Answers a request to an address without a route: `e` says why there is none. */
export function answerElsewhere(
  pages: PageContext,
  code: BuiltinCode,
  rulesFor: RulesOf,
): (
  e: HttpError,
  base: HookContext,
  headers: Headers,
  path: string,
  unseen?: boolean,
) => Promise<Response> {
  const { app } = pages
  const letIn = !pluginsAsk(app)
  // `unseen`: nothing of the app has the request's context yet, so what is asked here may have it, not a copy.
  return async (e, base, headers, path, unseen = false) => {
    const ctx = unseen ? withPluginValues(withRoute(base, {}, NO_ROUTE)) : unrouted(base)
    const enter = rulesFirst(app, code, rulesFor, ctx, headers, path)
    const access: Access = { checks: [], asked: 0, passed: 0, enter }
    const answer = await fromThrown(pages, e, ctx, headers, null, letIn ? access : undefined)
    // Its body may have been read, up to the limit: this is the request to read it from.
    base.request = ctx.request
    // It may be a built file of the release that another instance runs. A cache in front of the app would keep its
    // 404 for minutes, also once this instance has the file.
    answer.headers.set('cache-control', 'no-store')
    return answer
  }
}
