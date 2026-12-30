/**
 * Addresses without a route in a server in Duoryn: the answer 404, as `answerElsewhere` of `server/elsewhere.ts` gives it.
 * It is drawn like a page whose route is every address that no other has.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { listText, text } from '#compiler/duoryn'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import type { RouteDef } from '#router'
import { type App, plainErrorPage } from '#server'
import type { ResolvedConfig } from './config.ts'
import { NOTHING_PASSED } from './duo-hooks.ts'
import { frameOf } from './duo-pages.ts'
import type { BuiltRoutes, ServedPage, ServedRoute } from './duo-routes.ts'
import { type AnswerRules, rulesOfRoute } from './duo-rules.ts'

/** Its pattern, which rules by path see. */
const EVERY = '/[...nowhere]'

/** What the program answers where no route does. */
export interface Nowhere {
  /** The error page with its layouts, when it is a file of the app. */
  readonly route: ServedRoute
  /** Fyrqo's own page, in an app without one. */
  readonly html: string | undefined
  /** Why the JavaScript draws the page. */
  readonly stays: string | undefined
  /** Whoever asks for HTML gets a page. */
  readonly paged: boolean
  /** The addresses that the JavaScript answers though no route has them. */
  readonly others: readonly string[]
  /** The folders whose pages have an error page of their own. */
  readonly folders: readonly string[]
}

type Folder = NonNullable<App['fallbacks']>[number]
type Boundary = NonNullable<Folder['notFound']>

const boundaryOf = (folder: Folder | undefined): Boundary | undefined =>
  folder && (folder.notFound ?? folder.error)

const ASKS = ['guard', 'before', 'after'] as const

/** The error page of the app as a page, or why the JavaScript draws it. */
function pageOf(
  config: ResolvedConfig,
  { manifest, options = {}, serverHooks }: BuiltRoutes,
  folder: Folder,
  { page, layouts }: Boundary,
): ServedPage | string {
  const { head } = page
  if (typeof head === 'function') return 'the `head` of its page is a function'
  if (layouts.some((of) => ASKS.some((name) => Reflect.get(of, name) !== undefined)))
    return 'a layout around its page has a guard or hooks'
  // Those of the app run for routes only, so nobody was let in where a layout reads something.
  if ((serverHooks?.before || serverHooks?.after) && layouts.some(({ loader }) => loader))
    return 'a layout around its page has a loader, and the app has hooks'
  const route: RouteDef = {
    id: '/',
    pattern: EVERY,
    page: { ...(head && { head }), default: () => null },
    layouts,
  }
  const frame = manifest && frameOf({ manifest, options, routes: [] }, route, true)
  if (!frame) return 'the build does not know its page'
  const own = folder.notFound ? '+404.tsx' : '+error.tsx'
  const files = [...layouts.map((_, i) => `${folder.layoutIds?.[i] ?? ''}.tsx`), own]
  const parts = files.map((name, i) => {
    const file = join(config.routesDir, name)
    const layout = layouts[i]
    const [loader, says] = [layout?.loader !== undefined, typeof layout?.head === 'function']
    return layout
      ? ({ kind: 'layout', file, loader, head: says } as const)
      : ({ kind: 'page', file, loader, head: says, nowhere: true } as const)
  })
  return parts.every(({ file }) => existsSync(file)) ? { parts, frame } : 'it is no `.tsx` file'
}

/** What the program answers where no route does, or `undefined` where only the JavaScript knows it. */
export function nowhereIn(
  config: ResolvedConfig,
  app: BuiltRoutes,
  packs: boolean,
): Nowhere | undefined {
  const { fallbacks, options = {}, routes, serverHooks } = app
  const isElsewhere =
    config.backend.runtime === 'rust' ||
    serverHooks?.handle !== undefined ||
    [options.i18n, options.api?.version, options.cors, options.dev].some(Boolean) ||
    // A deployment that serves some of the routes says so of the others.
    Object.values(options.routes ?? {}).some((paths) => paths?.length)
  if (isElsewhere || !fallbacks) return undefined
  const every: RouteDef = { id: '/', pattern: EVERY, page: { default: () => null }, layouts: [] }
  const rules = rulesOfRoute(every, options, packs, true)
  if (typeof rules === 'string') return undefined
  const root = fallbacks.find(({ id }) => id === '/')
  const own = boundaryOf(root)
  const others = fallbacks.filter((of) => boundaryOf(of)?.page !== own?.page)
  // One of a group or of a folder with a parameter could be the nearest one of any address.
  const isUnclear = others.some(({ pattern }) => pattern === '/' || pattern.includes('['))
  const found = isUnclear
    ? 'a folder has an error page of its own, and its address is not always the same'
    : root && own && pageOf(config, app, root, own)
  const stays = typeof found === 'string' ? found : undefined
  const page = typeof found === 'object' ? found : undefined
  return {
    route: {
      nowhere: true,
      pattern: EVERY,
      file: page?.parts.at(-1)?.file ?? '',
      ...(page && { page }),
      rules: new Map<string, AnswerRules>(rules),
    },
    html: found ? undefined : plainErrorPage(404, 'Not found'),
    stays,
    paged: routes.some((route) => route.page),
    others: (options.builtins ?? []).map(({ path }) => path),
    folders: others.map(({ pattern }) => pattern),
  }
}

/** The function of the program for a request that no route takes. `own`: the functions of each place, this one's last. */
export function nowhereCode(
  nowhere: Nowhere | undefined,
  own: readonly (readonly { readonly name: string }[])[],
  {
    asks,
    hooks,
    uses,
  }: {
    /** What a request gets before the code of the app sees it. */
    asks: string
    /** The app has hooks. They run for routes only, so nothing comes from them. */
    hooks: boolean
    uses: string
  },
): string {
  if (!nowhere) return ''
  const { html, paged, others, folders } = nowhere
  const place = own.length - 1
  const page = own[place]?.[0]?.name
  const given = `asked${hooks ? `, ${NOTHING_PASSED}` : ''}, request`
  const drawn = page
    ? `    var asked = askedFor(path, request.method, emptyList<Text>(), emptyList<Option<Text>>())
${asks}    if !hasTurn(false) { return full() }
    return match ${page}(${given}) { Ok(made) { own(${place}, request, missing(made)) } Err(_reason) { beside(request, "") } }`
    : html === undefined
      ? '    return inTurn(request, "")'
      : `    if !hasTurn(false) { return full() }
    return own(${place}, request, missing(pageAnswer(${text(html)}, [nothingGiven()], "")))`
  const json = `if !hasTurn(false) { return full() }
        return own(${place}, request, missing(${paged ? 'variedOnAccept(' : '('}failure(404, title(404), "Not found"))))`
  return `/// The addresses that the JavaScript answers though they have no route, and the folders with an error page of their own.
private const ELSEWHERE: List<Text> = ${listText([...others])}
private const APART: List<Text> = ${listText([...folders])}

/// An answer to an address without a route, which nobody may keep: another release may have something there.
private fn missing(answer: Answer) -> Answer {
    var out = withHeader(answer, "cache-control", "no-store".asBytes())
    out.response.status = 404
    return out
}

/// The answer where no route has the \`path\`. The JavaScript answers for what only it knows: files that came after the
/// start, its own addresses, and one that is written in an unusual form.
private fn nowhere(request: Request, path: Text) -> Response uses ${uses} {
    if !["GET", "HEAD"].contains(request.method) || !isPlainAddress(path) || path.startsWith(${text(ASSETS_PREFIX)}) || ELSEWHERE.contains(path) || mayBeFile(FILES, path) { return inTurn(request, "") }
${
  paged
    ? `    if !requestHeader("accept").contains("text/html") {
        ${json}
    }
    if APART.any(folder => path == folder || path.startsWith(folder + "/")) { return inTurn(request, "") }
${drawn}`
    : `    ${json.replace('\n        ', '\n    ')}`
}
}

`
}
