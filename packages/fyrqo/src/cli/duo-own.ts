/** The functions of a server in Duoryn that answer the routes themselves, and which of them answers what. */
import { ENDPOINT_NEEDS, FORM, SENT, type ServerText, text } from '#compiler/duoryn'
import { CACHE_PAGE } from '#config/defaults'
import { isRecord } from '#config/guards'
import type { ErrorPages } from './duo-error-pages.ts'
import { type Place, searchOf } from './duo-halves.ts'
import { STATE } from './duo-hooks.ts'
import { type KeptWith, keptCode } from './duo-kept.ts'
import { PageTexts, pageCode } from './duo-pages.ts'
import { actionCode, responseCheck, runner, searchCode } from './duo-runner.ts'
import type { MainParts } from './duo-server.ts'
import type { SureChecks } from './validator-duoryn-sure.ts'

type Json = Record<string, unknown>

/** For each route, the methods that this program answers and the function for each. */
export type OwnRoutes = readonly (readonly {
  method: string
  name: string
  page?: boolean
  /** Of a page: no other part of it has a loader that has its say before a redirect. */
  alone?: boolean
  /** Of an endpoint: it does more than answer. */
  acts?: boolean | undefined
  /** It reads the form that was sent. */
  forms?: boolean | undefined
  /** It is the action of a page. */
  action?: boolean | undefined
  /** Of a page: an error that it throws may have a page here. */
  shows?: boolean
  /** Hooks of its own `route()` stand around it. */
  inner?: boolean
}[])[]

/** The functions of the hooks of an endpoint's own `route()`. */
export const innerOf = ({ own }: ServerText['endpoints'][number]): string[] =>
  own ? [...own.before, ...own.after].map(({ name }) => name) : []

const asks = (method: string): string => (method === 'GET' ? '"GET", "HEAD"' : text(method))

/** A function that tells whether a method of a route is one of those with `is`. */
export function whetherOf(
  name: string,
  own: OwnRoutes,
  is: (one: OwnRoutes[number][number]) => unknown,
): string {
  const known = own
    .map((all, i) => ({ i, methods: all.filter(is).map((e) => asks(e.method)) }))
    .filter(({ methods }) => methods.length)
    .map(({ i, methods }) => `${i} { [${methods.join(', ')}].contains(method) }`)
    .join(' ')
  return `private fn ${name}(route: Int, method: Text) -> Bool { return match route { ${known} else { false } } }`
}

/** A function that tells whether a route is one of those with `is`. */
export function whether(
  name: string,
  own: OwnRoutes,
  is: (one: OwnRoutes[number][number]) => unknown,
): string {
  const some = own.flatMap((all, i) => (all.some(is) ? [i] : []))
  const known = some.map((i) => `${i} { true }`).join(' ')
  return `private fn ${name}(route: Int) -> Bool { return match route { ${known} else { false } } }`
}

export function callsOf(own: OwnRoutes, hooks: boolean): string {
  const given = hooks ? `asked, ${STATE}, request` : 'asked, request'
  return own
    .flatMap((all, i) => {
      const calls = all.map((e) => {
        const answer = `${e.name}(${given})?`
        if (e.shows)
          return `${asks(e.method)} { match ${e.name}(${given}) { Ok(made) { return Ok(Some(made)) } Err(reason) { return Ok(Some(pageFailed(${i}, reason, ${given})?)) } } }`
        // A page begins with the headers of the hooks, and those of a method put them on themselves.
        const made = hooks && !e.inner && !e.page ? `madeFor(${answer}, ${STATE}.given)` : answer
        return `${asks(e.method)} { return Ok(Some(${made})) }`
      })
      const other = 'else { return Ok(None<Answer>()) }'
      return calls.length
        ? [`        ${i} { match request.method { ${calls.join(' ')} ${other} } }`]
        : []
    })
    .join('\n')
}

/** The functions that answer the routes of `places`, and which of them answers what. */
export function runnersOf(
  places: readonly Place[],
  endpoints: ServerText['endpoints'],
  parts: Pick<MainParts, 'timeout' | 'session'> & {
    uses: string
    lasts: (name: string) => boolean
    hooks: boolean
    images: boolean
    kept: KeptWith
    errors?: ErrorPages | undefined
  },
  {
    operations,
    roots,
    sure,
  }: { operations: Json; roots: ReadonlyMap<string, string>; sure: SureChecks },
): { own: OwnRoutes; runners: string[] } {
  const { timeout, uses, lasts, hooks, images, kept: copies, errors } = parts
  const sessions = parts.session !== undefined
  const runners: string[] = []
  const texts = new PageTexts()
  const own = places.map(({ pattern, route }, i) => {
    const { file, page, rules, kept } = route ?? {}
    if (kept) {
      if (!endpoints.some((e) => e.file === file)) return []
      const name = `kept_${i}`
      runners.push(keptCode(name, kept, copies))
      // Whoever draws the pages of the app answers when there is no copy.
      return [{ method: 'GET', name, page: true, alone: true }]
    }
    if (page) {
      const made = endpoints.find((e) => e.file === file && e.method === 'GET')
      if (!made) return []
      const name = `page_${i}`
      const schemas = searchOf(operations, route)
      const drawn = (name: string, of: typeof made, method: 'GET' | 'POST'): string => {
        const isFilled = page.parts.at(-1)?.kind === 'inside'
        const around = of.layouts ?? []
        const all = isFilled
          ? [...around.slice(0, -1), of.name, ...around.slice(-1)]
          : [...around, of.name]
        const form = of.inputs.find(({ part }) => part === FORM)
        return pageCode(name, all, page.frame, {
          cache: rules?.get(method)?.cache ?? CACHE_PAGE,
          uses,
          limit: timeout > 0 && all.some(lasts) ? `timeLimit(${timeout})` : '',
          search: searchCode(schemas, roots, of.inputs),
          islands: of.islands,
          hooks,
          texts,
          images,
          filled: isFilled,
          ...(of.after && { after: { form, whole: of.inputs.some(({ part }) => part === SENT) } }),
        })
      }
      runners.push(drawn(name, made, 'GET'))
      const loaders = page.parts.filter(({ loader }) => loader)
      const shows = !route?.failure && errors?.byRoute.has(pattern) === true
      const shown = { method: 'GET', name, page: true, alone: loaders.length < 2, shows }
      const action = endpoints.find((e) => e.file === file && e.action)
      if (!action) return [shown]
      const [own, inner] = [`run_${i}_POST`, `made_${i}_POST`]
      const after = endpoints.find((e) => e.file === file && e.after)
      const behind = after && `after_${i}`
      if (after && behind) runners.push(drawn(behind, after, 'POST'))
      runners.push(
        runner(inner, action, {}, roots, sure, uses, {
          timeout,
          lasts: lasts(action.name),
          hooks,
          cache: undefined,
          search: searchCode(schemas, roots, action.inputs),
        }),
        actionCode(own, inner, uses, hooks, behind, sessions),
      )
      return [shown, { method: 'POST', name: own, acts: true, forms: true, action: true }]
    }
    return endpoints
      .filter((e) => e.file === file)
      .map((endpoint) => {
        const { method } = endpoint
        const schemas = operations[`${method} ${pattern}`]
        const name = `run_${i}_${method}`
        const made = `made_${i}_${method}`
        const all = isRecord(schemas) ? schemas : {}
        const cache = rules?.get(method)?.cache
        const lasting = [endpoint.name, ...innerOf(endpoint)].some(lasts)
        const search = searchCode(searchOf(operations, route), roots, endpoint.inputs)
        const more = { timeout, lasts: lasting, hooks, cache, search }
        const operation = `${method} ${pattern}`
        const check = responseCheck(name, made, operation, all.responses, roots, { uses, hooks })
        runners.push(runner(check ? made : name, endpoint, all, roots, sure, uses, more))
        if (check) runners.push(check)
        const { acts, forms, own } = endpoint
        return { method, name, acts, forms, inner: own !== undefined }
      })
  })
  return { own, runners: [...texts.code(), ...runners] }
}

/** Lets the JavaScript draw the page behind an action that has done its work: that brings the outcome in place of the form. */
export const DRAWN = `/// Lets the JavaScript answer, with what an action came to when that must not run again.
private fn drawnFor(request: Request, counted: Text, reason: Text) -> Response uses ${ENDPOINT_NEEDS} {
    let why = thrownWith(reason).reason
    if !isOutcome(why) { return beside(request, counted) }
    var drawn = request
    drawn.body = why.slice(1).asBytes()
    return passedBeside(drawn, counted, true, 0)
}`
