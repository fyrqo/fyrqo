/**
 * What a request to a route passes, found out once for each route, method and set of rules: the checks, limits and hooks
 * the route has, in their order. A request runs these and looks for no others.
 */
import { API_SECURITY_CHECK } from '#config/defaults'
import { firstOf, type Maybe, whenHere } from '#config/maybe'
import type { After, EndpointModule, HookRequestContext, PageModule, RouteDef } from '#router'
import type { ResolvedRules } from '#router/rules'
import type * as Spec from '#spec'
import { type Access, ask, checksOf } from './access.ts'
import type { App, HookContext } from './app-types.ts'
import type { BuiltinCode } from './builtins.ts'
import { type Operation, operationOf, unauthorized } from './contract.ts'
import type { answerElsewhere } from './elsewhere.ts'
import { type PageContext, renderPage } from './pages.ts'
import { crossSite, isForm, runOnce } from './request-context.ts'
import { notFound, refusal } from './responses.ts'
import type { routeCache } from './route-cache.ts'
import {
  applyLimits,
  checkedAnswer,
  hooksOf,
  layoutAfter,
  limitsOf,
  typedSearch,
} from './route-handler.ts'
import { bodyInput, limitBody, routeHeaderRules } from './rules.ts'
import type { AnsweredBy, Visit } from './visit.ts'
import { guarded } from './visitor.ts'

/** A request on its way through a route. */
export interface Pass {
  visit: Visit
  /** The context as `handle` passed it on, whose request came. */
  base: HookContext
  ctx: HookRequestContext
  /** The path routes match. */
  path: string
  /** The path of the version that answers, in place of the one asked for. */
  versioned: string | undefined
  /** How far it came through the route's checks: an error page shows no more than they allow. */
  access: Access | undefined
}

/** One thing between a request and its answer. What it gives is the answer: nothing after it runs. */
type Step = (pass: Pass) => Maybe<Response | undefined>

export interface Plan extends AnsweredBy {
  rules: ResolvedRules
  method: string
  wantsPage: boolean
  /** `api.version` picked the endpoint. */
  versioned: boolean
  /**
   * The endpoint's operation for the method; `null` for a page. Known before anything answers: the search's 400 and a
   * timeout's 504 are the endpoint's answers too, as on the Rust runtime.
   */
  operation: Operation | undefined | null
  /** A page and an endpoint at one URL: `Accept` picks the answer, an error too, so caches must key on it. */
  negotiated: boolean
  /** What it passes before its answer. */
  steps: readonly Step[]
  answer: (pass: Pass) => Maybe<Response>
  /** The `after` hooks: they see every answer, also those before the route's guards and `before` hooks. */
  after: readonly After[]
}

/** What the steps use of the handler. */
export interface PlanParts {
  pages: PageContext
  code: BuiltinCode
  headerRules: readonly Spec.HeaderRule[]
  elsewhere: ReturnType<typeof answerElsewhere>
  cache: Pick<ReturnType<typeof routeCache>, 'cached' | 'cachedRoute'>
  /** Gives a context the app's codecs, when it has some. */
  readBodies: ((ctx: HookRequestContext) => void) | undefined
  retry: ReturnType<NonNullable<BuiltinCode['idempotency']>['replays']> | undefined
}

/** Which request a plan is for, beside its route. */
type Asked = Pick<Plan, 'rules' | 'method' | 'wantsPage' | 'versioned'>

const isRead = (method: string): boolean => method === 'GET' || method === 'HEAD'

/** The plans of an app's routes, each made for the first request that needs it. */
export function routePlans(parts: PlanParts): (route: RouteDef, asked: Asked) => Plan {
  const made = new Map<RouteDef, Plan[]>()
  return (route, asked) => {
    let plans = made.get(route)
    if (!plans) {
      plans = []
      made.set(route, plans)
    }
    for (const plan of plans)
      if (
        plan.method === asked.method &&
        plan.wantsPage === asked.wantsPage &&
        plan.rules === asked.rules &&
        plan.versioned === asked.versioned
      )
        return plan
    const plan = planOf(parts, route, asked)
    // A method can have any name on some hosts: these plans are not kept without end.
    if (plans.length >= MOST_PLANS) plans.shift()
    plans.push(plan)
    return plan
  }
}
const MOST_PLANS = 32

function planOf(parts: PlanParts, route: RouteDef, asked: Asked): Plan {
  const { app } = parts.pages
  const endpoint = asked.wantsPage ? undefined : route.endpoint
  const leaf = endpoint ?? route.page
  const checks = checksOf(app, route.ruleLayouts ?? route.layouts, leaf)
  return {
    ...asked,
    headers: routeHeaderRules(parts.headerRules, asked.rules),
    operation: endpoint ? operationOf(endpoint, asked.method) : null,
    negotiated:
      isRead(asked.method) && route.page !== undefined && route.endpoint?.GET !== undefined,
    steps: [
      ...addressSteps(parts, route, asked, leaf),
      ...refusingSteps(parts, route, asked, endpoint),
      ...appSteps(parts, route, asked, checks),
    ],
    answer: endpoint
      ? endpointAnswer(parts, route, asked, endpoint, checks.length > 0)
      : pageAnswer(parts, route, asked, checks.length > 0),
    after: hooksOf(app.hooks?.after, route.ruleLayouts ?? route.layouts, layoutAfter, leaf?.after),
  }
}

/** What the address and the method alone decide: the search, the reader's language, a method nothing answers. */
function addressSteps(
  { pages, elsewhere }: PlanParts,
  route: RouteDef,
  { method, wantsPage }: Asked,
  leaf: EndpointModule | PageModule | undefined,
): Step[] {
  const { app, i18n } = pages
  const steps: Step[] = []
  const search = leaf?.search
  if (search !== undefined)
    steps.push(({ visit, base, ctx }) =>
      whenHere(typedSearch(app, route, search, base.url.searchParams), (parsed) => {
        if ('response' in parsed) return visit.headers.onto(parsed.response)
        ctx.search = parsed.value
        return undefined
      }),
    )
  if (wantsPage && i18n)
    steps.push(({ visit, base, path }) => {
      const { loc } = visit
      // A page at a URL without its locale: to the reader's locale's URL.
      if (
        loc?.notFound &&
        i18n.o.pages &&
        (loc.path !== base.url.pathname || !i18n.o.routing.startsWith('prefix'))
      )
        return elsewhere(notFound(), base, visit.headers.all, path)
      if (!loc?.redirect) return undefined
      const to = new Response(null, {
        status: loc.status ?? 302,
        headers: { location: loc.redirect, 'cache-control': 'no-store' },
      })
      if (loc.vary) for (const v of loc.vary) to.headers.append('vary', v)
      return to
    })
  const action = route.page?.action
  if (!isRead(method) && !route.endpoint && (method !== 'POST' || !action))
    steps.push(({ visit }) => {
      const allow = action ? 'GET, HEAD, POST' : 'GET, HEAD'
      throw refusal(visit.headers, 405, 'Method Not Allowed', { allow })
    })
  return steps
}

/** What refuses a request on its headers alone, before anything of the app runs (429, 401, the CSRF 403, 413). */
function refusingSteps(
  { pages, code }: PlanParts,
  route: RouteDef,
  { rules, method }: Asked,
  endpoint: EndpointModule | undefined,
): Step[] {
  const { app, csrf, trusted } = pages
  const steps: Step[] = []
  if (app.options?.rateLimit || rules.rateLimit)
    steps.push(({ visit, ctx, path, versioned }) => {
      const limits = limitsOf(app, code, rules, path, versioned)
      if (limits.length === 0) return undefined
      return applyLimits(code, limits, ctx, route.id, visit.headers).then((refused) => {
        if (refused) throw refused
        return undefined
      })
    })
  // A missing credential is a 401 before the guards and hooks that would verify it, and before `bodyLimit`: the check
  // reads headers only, a body without `Content-Length` is not read for a client that may not call the operation, and
  // that client learns nothing of its limits (as Fastify, whose auth runs in `onRequest`, before the body is parsed and
  // its limit checked).
  const api = app.options?.api
  const operation = endpoint && operationOf(endpoint, method)
  if (operation && (api?.securityCheck ?? API_SECURITY_CHECK) !== 'document')
    if (operation.security ?? api?.defaultSecurity)
      steps.push(({ visit, ctx }) => {
        const denied = unauthorized(api, operation, ctx)
        return denied && visit.headers.onto(denied)
      })
  // A form posted to an endpoint from another site (CSRF; JSON can't be sent cross-site without CORS) next: it carries
  // the visitor's cookies, so it passes the 401 when the scheme is a cookie. Like the 401 it reads headers only, so it
  // is refused before its body is read and before any guard or hook of the app runs.
  if (csrf && endpoint && !isRead(method))
    steps.push(({ visit, base, ctx }) => {
      if (!isForm(base.request) || !crossSite(ctx, trusted)) return undefined
      ctx.audit('csrf.refused', { path: ctx.url.pathname })
      throw refusal(visit.headers, 403, 'Cross-site form submission')
    })
  // `bodyLimit`: a body over it is refused before anything of the app reads it.
  const { bodyLimit } = rules
  if (bodyLimit !== undefined)
    steps.push(({ visit, ctx }) =>
      whenHere(limitBody(ctx.request, bodyLimit), (limited) => {
        if (!limited)
          throw refusal(visit.headers, 413, 'Payload Too Large', { connection: 'close' })
        ctx.request = limited
        return undefined
      }),
    )
  if (!isRead(method))
    steps.push(({ ctx }) => {
      bodyInput(ctx.request)
      return undefined
    })
  return steps
}

/** What the app asks: its plugins, then its hooks and guards. */
function appSteps(
  { pages: { app, dev } }: PlanParts,
  route: RouteDef,
  { rules }: Asked,
  checks: Access['checks'],
): Step[] {
  const steps: Step[] = []
  const { plugins } = app
  // The plugins (RFC 0031) enter here: a refused request runs nothing of theirs. Their rules are the route rules' own
  // levels.
  if (plugins)
    steps.push(({ visit, ctx }) =>
      plugins.enter(ctx, rules).then((entered) => entered && visit.headers.onto(entered)),
    )
  const guards = checks.some((check) => 'guard' in check)
  steps.push((pass) => {
    const { visit, base, ctx } = pass
    if (guards) guarded.add(base.request)
    pass.access = { checks, asked: 0, passed: 0 }
    if (checks.length === 0) return undefined
    return whenHere(
      ask(route, ctx, pass.access, dev),
      (early) => early && visit.headers.onto(early),
    )
  })
  return steps
}

/** The endpoint's answer. `gated`: somebody may be refused before it. */
function endpointAnswer(
  { pages: { app }, cache: { cached, cachedRoute }, readBodies, retry }: PlanParts,
  route: RouteDef,
  { rules, versioned }: Asked,
  endpoint: EndpointModule,
  gated: boolean,
): Plan['answer'] {
  const setting = endpoint.idempotent
  // An endpoint `api.version` picked is answered for this request alone: the cache keys on the URL.
  const caches = !versioned && rules.revalidate !== undefined
  return ({ visit, ctx }) => {
    visit.routed = ctx
    readBodies?.(ctx)
    const { headers } = visit
    const entry = caches && cachedRoute(route, ctx, headers.all, endpoint, rules, gated)
    if (entry) return cached.serve(entry, ctx, headers.all)
    const run = (): Maybe<Response> =>
      checkedAnswer(app, route, endpoint, ctx, headers, rules.cache)
    const answer = setting ? runOnce(retry, ctx, route.id, setting, async () => run()) : run()
    // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
    return whenHere(answer, (response) => headers.onto(response))
  }
}

/** The page. `gated`: somebody may be refused before it. */
function pageAnswer(
  { pages, cache: { cached, cachedRoute }, retry }: PlanParts,
  route: RouteDef,
  { rules }: Asked,
  gated: boolean,
): Plan['answer'] {
  const { page } = route
  return ({ visit, ctx }) => {
    const headers = visit.headers.all
    // Somebody may be refused here: what lets this request in is not asked by a cache in front of the app.
    const entry = rules.revalidate && cachedRoute(route, ctx, headers, undefined, rules, gated)
    if (entry) return cached.serve(entry, ctx, headers)
    if (!page) throw refusal(headers, 405, 'Method Not Allowed')
    return runOnce(retry, ctx, route.id, page.idempotent, () =>
      renderPage(pages, page, route.layouts, ctx, headers, route.loading, rules.cache),
    )
  }
}

/** Takes a request through its plan. */
export const through = ({ steps, answer }: Plan, pass: Pass): Maybe<Response> =>
  whenHere(
    firstOf(steps, (step) => step(pass)),
    // Only where every step let it on: whatever else a step gives, the route's own answer is not for this visitor.
    (early) => (early === undefined ? answer(pass) : early),
  )
