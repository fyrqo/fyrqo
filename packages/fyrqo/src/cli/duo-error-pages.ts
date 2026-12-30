/**
 * The error pages of an app in a server in Duoryn, as `server/pages.ts` draws them: that of a page which throws
 * `notFound()` or `error(403)`, and the answer 404 to an address without a route (`server/elsewhere.ts`). Each is
 * compiled like a page.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { listText, text } from '#compiler/duoryn'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import type { RouteDef } from '#router'
import { type App, plainErrorPage } from '#server'
import { pageElements } from '#server/document'
import type { ResolvedConfig } from './config.ts'
import { NOWHERE, type Place } from './duo-halves.ts'
import { NOTHING_PASSED, STATE, takenBy } from './duo-hooks.ts'
import { inLanguage } from './duo-locale.ts'
import type { OwnRoutes } from './duo-own.ts'
import { frameOf } from './duo-pages.ts'
import type { BuiltRoutes, ServedPage, ServedRoute, Stay } from './duo-routes.ts'
import { type AnswerRules, rulesOfRoute } from './duo-rules.ts'
import { answering } from './duo-session.ts'

/** Its pattern, which rules by path see. */
const EVERY = '/[...nowhere]'

/** The file of the page for an error, "" for Fyrqo's own, or `undefined` where the JavaScript draws it. */
type Shown = string | undefined

/** What the program answers where no route does. */
export interface Nowhere {
  /** Its error pages by the address of their folder, the longest first and that of the start, "", last. */
  readonly shown: readonly { readonly folder: string; readonly file: Shown }[]
  /** Whoever asks for HTML gets a page. */
  readonly paged: boolean
  /** The addresses that the JavaScript answers though no route has them. */
  readonly others: readonly string[]
}

/** The error pages of an app. */
export interface ErrorPages {
  /** Those that the program may draw, as routes that no address leads to. */
  readonly routes: readonly ServedRoute[]
  /** The pages for what a page throws, by its pattern: for a 404, and for any other error. */
  readonly byRoute: ReadonlyMap<string, { readonly missing: Shown; readonly other: Shown }>
  readonly nowhere: Nowhere | undefined
  /** Why the JavaScript draws one of them. */
  readonly stays: readonly Stay[]
}

type Folder = NonNullable<App['fallbacks']>[number]
type Boundary = NonNullable<Folder['notFound']>
type Kind = 'notFound' | 'error'

/** The file of an error page of a folder, as the build names it. */
const nameIn = ({ id = '' }: Folder, kind: Kind): string =>
  join(id, kind === 'notFound' ? '+404.tsx' : '+error.tsx').replace(/^\//, '')

/** The error page of a folder as a page, or why the JavaScript draws it. */
function pageOf(
  config: ResolvedConfig,
  { manifest, options = {} }: BuiltRoutes,
  folder: Folder,
  kind: Kind,
  { page, layouts }: Boundary,
): ServedPage | string {
  const { head } = page
  const route: RouteDef = {
    id: '/',
    pattern: EVERY,
    // Only that it is a function counts here.
    page: {
      ...(head && { head: typeof head === 'function' ? () => ({}) : head }),
      default: () => null,
    },
    layouts,
  }
  const frame = manifest && frameOf({ manifest, options, routes: [] }, route, true)
  if (!frame) return 'the build does not know its page'
  const files = [
    ...layouts.map((_, i) => `${folder.layoutIds?.[i] ?? ''}.tsx`),
    nameIn(folder, kind),
  ]
  const parts = files.map((name, i) => {
    const file = join(config.routesDir, name)
    const layout = layouts[i]
    const [loader, says] = [layout?.loader !== undefined, typeof layout?.head === 'function']
    return layout
      ? ({ kind: 'layout', file, loader, head: says } as const)
      : ({ kind: 'page', file, loader, head: typeof head === 'function', failure: true } as const)
  })
  return parts.every(({ file }) => existsSync(file)) ? { parts, frame } : 'it is no `.tsx` file'
}

const ASKS = ['guard', 'before', 'after'] as const

/** Why only the JavaScript knows whether the layouts around an error page let a visitor in who has asked for no route. */
function asksFirst({ layouts }: Boundary, { serverHooks }: BuiltRoutes): string | undefined {
  if (layouts.some((of) => ASKS.some((name) => Reflect.get(of, name) !== undefined)))
    return 'a layout around its page has a guard or hooks'
  // Those of the app run for routes only, so nobody was let in where a layout reads something.
  if ((serverHooks?.before || serverHooks?.after) && layouts.some(({ loader }) => loader))
    return 'a layout around its page has a loader, and the app has hooks'
  return undefined
}

/** The rules of addresses without a route, or `undefined` where only the JavaScript knows them. */
function rulesOfNone(
  { options = {}, serverHooks }: BuiltRoutes,
  packs: boolean,
): Map<string, AnswerRules> | undefined {
  const isElsewhere =
    serverHooks?.handle !== undefined ||
    [options.api?.version, options.cors].some(Boolean) ||
    // A deployment that serves some of the routes says so of the others.
    Object.values(options.routes ?? {}).some((paths) => paths?.length)
  if (isElsewhere) return undefined
  const every: RouteDef = { id: '/', pattern: EVERY, page: { default: () => null }, layouts: [] }
  const rules = rulesOfRoute(every, options, packs, true)
  return typeof rules === 'string' ? undefined : rules
}

/** What the program answers where no route does, and why not each time. */
function nowhereIn(
  app: BuiltRoutes,
  fallbacks: readonly Folder[],
  shownBy: (of: Boundary | undefined) => Shown,
): { nowhere: Nowhere; stays: string | undefined } {
  const { options = {}, routes } = app
  const pick = (of: Folder | undefined) => of && (of.notFound ?? of.error)
  const own = pick(fallbacks.find(({ id }) => id === '/'))
  const others = fallbacks.filter((of) => pick(of)?.page !== own?.page)
  // One of a group or of a folder with a parameter could be the nearest one of any address.
  const isUnclear = others.some(({ pattern }) => pattern === '/' || pattern.includes('['))
  let stays = isUnclear
    ? 'a folder has an error page of its own, and its address is not always the same'
    : undefined
  const shown = (folder: string, of: Boundary | undefined) => {
    const why = of && asksFirst(of, app)
    stays ??= why
    return { folder, file: isUnclear || why ? undefined : shownBy(of) }
  }
  const nowhere = {
    shown: [
      ...others
        .map((of) => shown(of.pattern, pick(of)))
        .sort((a, b) => b.folder.length - a.folder.length),
      shown('', own),
    ],
    paged: routes.some((route) => route.page),
    others: (options.builtins ?? []).map(({ path }) => path),
  }
  return { nowhere, stays }
}

/** The error pages of the app that the program may draw. `packs`: it compresses its answers. */
export function errorPagesOf(
  config: ResolvedConfig,
  app: BuiltRoutes,
  packs: boolean,
): ErrorPages | undefined {
  const { fallbacks, options = {}, routes, manifest } = app
  if (!fallbacks || !manifest || config.backend.runtime === 'rust' || options.dev) return undefined
  const known = new Map<Boundary['page'], ServedRoute | undefined>()
  const stays: Stay[] = []
  // A page is that of the outermost folder which has it.
  const outermost = [...fallbacks].sort((a, b) => (a.id ?? '').length - (b.id ?? '').length)
  for (const folder of outermost)
    for (const kind of ['notFound', 'error'] as const) {
      const of = folder[kind]
      if (!of || known.has(of.page)) continue
      const page = pageOf(config, app, folder, kind, of)
      const pattern = nameIn(folder, kind)
      if (typeof page === 'string') stays.push({ pattern, why: page })
      known.set(
        of.page,
        typeof page === 'string'
          ? undefined
          : { failure: true, pattern, file: join(config.routesDir, pattern), page },
      )
    }
  const shownBy = (of: Boundary | undefined): Shown => {
    if (!of) return ''
    const page = known.get(of.page)
    return page?.file
  }
  const byRoute = new Map<string, { missing: Shown; other: Shown }>()
  for (const { page, pattern, id, layouts, error, notFound } of routes) {
    // Its own styles and elements stand in its error pages too.
    if (!page || manifest.routeCss?.[id] || pageElements(manifest, id)) continue
    const loading = layouts.filter(({ loader }) => loader)
    const isAlone = loading.length + (page.loader ? 1 : 0) < 2
    // Another loader could have had its say first: those around the error page are asked when it is drawn.
    const shown = (of: Boundary | undefined): Shown =>
      isAlone || loading.every((layout) => of?.layouts.includes(layout)) ? shownBy(of) : undefined
    const all = { missing: shown(notFound ?? error), other: shown(error) }
    if (all.missing !== undefined || all.other !== undefined) byRoute.set(pattern, all)
  }
  const drawn = [...known.values()].filter((page) => page !== undefined)
  const rules = rulesOfNone(app, packs)
  if (!rules) return { routes: drawn, byRoute, nowhere: undefined, stays }
  const { nowhere, stays: why } = nowhereIn(app, fallbacks, shownBy)
  if (why) stays.push({ pattern: NOWHERE, why })
  return {
    // The last one is the place of all these addresses, for its rules.
    routes: [...drawn, { failure: true, pattern: EVERY, file: '', rules }],
    byRoute,
    nowhere,
    stays,
  }
}

/** Fyrqo's own page of an error with the `status` and the `message` of the program. */
function plainCode(): string {
  const [status, message] = [599, '\uf8ff']
  return plainErrorPage(status, message)
    .split(message)
    .map((part) =>
      part
        .split(String(status))
        .map((one) => text(one))
        .join(' + intText(status) + '),
    )
    .join(' + escapeHtml(message) + ')
}

/** What the program calls the error pages by, and what they are given. */
interface Around {
  readonly places: readonly Place[]
  readonly own: OwnRoutes
  readonly hooks: boolean
  readonly uses: string
}

/** The number of the place whose code draws `file`, -1 for Fyrqo's own page, or `undefined` where nothing here does. */
function numberOf(file: Shown, { places, own }: Around): number | undefined {
  if (!file) return file === '' ? PLAIN_PAGE : undefined
  const at = places.findIndex(({ route }) => route?.failure && route.file === file)
  return own[at]?.length ? at : undefined
}
const PLAIN_PAGE = -1

/**
 * What a page answers that leads a visitor away, where other loaders run beside its own: one of them could have had its
 * say first. All of them stand around the error page too, so drawing that asks them.
 */
const ledCode = (hooks: boolean): string => {
  const [thrown, state] = hooks
    ? [
        `thrownAfter(reason, ${STATE}.given)`,
        `Passed { answer: None<Answer>(), locals: ${STATE}.locals, given: nothingGiven() }, `,
      ]
    : ['reason', '']
  return `match ledAway(${thrown}) {
        Some(away) {
            let page = pageOfError(route, 404)
            if isAlone(route) || page < 0 { return Err(reason) }
            var asking = asked
            asking.failed = "404 Not found"
            match errorPage(page, 404, "", asking, ${state}request) { Ok(tried) { return if tried.names.len == 1 { Ok(away) } else { Err(reason) } } Err(_other) { return Err(reason) } }
        }
        None { }
    }
    let error = thrownWith(reason)`
}

/** The functions that draw the page of an error, and what a page of the app answers when it throws one. */
export function errorsCode({ byRoute }: ErrorPages, around: Around): string {
  const { places, own, hooks, uses } = around
  const cases = new Map<string, number[]>()
  for (const [i, { pattern, route }] of places.entries()) {
    const shown = route?.page && !route.failure && !route.kept ? byRoute.get(pattern) : undefined
    if (!shown || !own[i]?.length) continue
    const [missing = ELSEWHERE, other = ELSEWHERE] = [shown.missing, shown.other].map((file) =>
      numberOf(file, around),
    )
    if (missing === ELSEWHERE && other === ELSEWHERE) continue
    const code =
      missing === other ? String(missing) : `if status == 404 { ${missing} } else { ${other} }`
    cases.set(code, [...(cases.get(code) ?? []), i])
  }
  const given = hooks ? `asked, ${STATE}, request` : 'asked, request'
  const drawn = places.flatMap(({ route }, i) => {
    const name = own[i]?.[0]?.name
    return route?.failure && name ? [`        ${i} { ${name}(${given})? }`] : []
  })
  const before = hooks ? `[${STATE}.given]` : '[nothingGiven()]'
  return `/// The page of the error that \`asked.failed\` says, which nobody may keep.
private fn errorPage(page: Int, status: Int, message: Text, ${takenBy(hooks)}) -> Result<Answer> uses ${uses} {
    var out = match page {
${drawn.join('\n')}
        else { pageAnswer(${plainCode()}, ${before}, "") }
    }
    out = withHeader(out, "cache-control", "no-store".asBytes())
    out.response.status = status
    return Ok(out)
}

/// The place of the page that a route has for an error, ${PLAIN_PAGE} for Fyrqo's own, and ${ELSEWHERE} where the JavaScript draws it.
private fn pageOfError(route: Int, status: Int) -> Int { return match route { ${[...cases].map(([code, routes]) => `${routes.join(', ')} { ${code} }`).join(' ')} else { ${ELSEWHERE} } } }

/// What a page answers that ended with \`reason\`: the page of an error that it threw itself, or \`reason\` where the JavaScript answers.
private fn pageFailed(route: Int, reason: Text, ${takenBy(hooks)}) -> Result<Answer> uses ${uses} {
    ${ledCode(hooks)}
    if !error.reason.startsWith("\\u0001") { return Err(reason) }
    let end = error.reason.indexOf(" ")
    let status = parseInt(error.reason.slice(1, end)).getOr(0)
    let page = pageOfError(route, status)
    if page == ${ELSEWHERE} || status < 400 || status > 599 { return Err(reason) }
    let message = error.reason.slice(end + 1)
    if !requestHeader("accept").contains("text/html") { return Ok(variedOnAccept(madeFor(failure(status, title(status), message), ${hooks ? `givenAfter(${STATE}.given, error.given)` : 'error.given'}))) }
    var failed = asked
    failed.failed = error.reason.slice(1)
    match errorPage(page, status, message, failed, ${hooks ? `${STATE}, ` : ''}request) {
        Ok(answer) { return Ok(madeFor(answer, error.given)) }
        Err(_other) { return Err(reason) }
    }
}
`
}
/** The JavaScript draws the page. */
const ELSEWHERE = -2

/**
 * The function of the program for a request that no route takes, whose place is the last one. `asks`: what a request gets
 * before the code of the app sees it. `speaks`: the app has languages.
 */
export function nowhereCode(
  { nowhere }: ErrorPages,
  asks: string,
  around: Around,
  speaks: boolean,
  sessions: boolean,
): string {
  if (!nowhere) return ''
  const { shown, paged, others } = nowhere
  const { places, hooks, uses } = around
  const place = places.length - 1
  const at = speaks ? 'spoken.path' : 'path'
  const pages = shown.map(({ folder, file }) => {
    const page = String(numberOf(file, around) ?? ELSEWHERE)
    return folder
      ? `if ${at} == ${text(folder)} || ${at}.startsWith(${text(`${folder}/`)}) { ${page} } else `
      : `{ ${page} }`
  })
  const json = `failure(404, title(404), "Not found")`
  const asksFirst = `    var asked = askedFor(path, request.method, emptyList<Text>(), emptyList<Option<Text>>())
    asked.failed = "404 Not found"
${speaks ? '    asked.lang = spoken.lang\n    asked.place = spoken.path\n    asked.vary = spoken.vary\n' : ''}${asks}`
  const ends = (made: string, inWords = false): string =>
    answering(
      sessions,
      String(place),
      made,
      '""',
      (answer) => `return own(${place}, request, ${inWords ? inLanguage(answer) : answer})`,
    )
  return `/// The addresses that the JavaScript answers though they have no route.
private const NOT_ROUTES: List<Text> = ${listText([...others])}

/// The answer where no route has the \`path\`. The JavaScript answers for what only it knows: files that came after the
/// start, its own addresses, and one that is written in an unusual form.
private fn nowhere(request: Request, path: Text${speaks ? ', spoken: Spoken' : ''}) -> Response uses ${uses} {
    if !["GET", "HEAD"].contains(request.method) || !isPlainAddress(path) || path.startsWith(${text(ASSETS_PREFIX)}) || NOT_ROUTES.contains(path) || mayBeFile(FILES, path) { return inTurn(request, "") }
${
  paged
    ? `    if !requestHeader("accept").contains("text/html") {
${sessions ? asksFirst : ''}        if !hasTurn(false) { return full() }
        ${ends(`withHeader(variedOnAccept(${json}), "cache-control", "no-store".asBytes())`)}
    }
    let page = ${pages.length > 1 ? pages.join('') : (pages[0] ?? '').slice(2, -2)}
    if page == ${ELSEWHERE} { return inTurn(request, "") }
${asksFirst}    if !hasTurn(false) { return full() }
    match errorPage(page, 404, "Not found", asked, ${hooks ? `${NOTHING_PASSED}, ` : ''}request) { Ok(made) { ${ends('made', speaks)} } Err(_reason) { return beside(request, "") } }`
    : `    if !hasTurn(false) { return full() }
${sessions ? asksFirst : ''}    ${ends(`withHeader(${json}, "cache-control", "no-store".asBytes())`)}`
}
}
`
}
