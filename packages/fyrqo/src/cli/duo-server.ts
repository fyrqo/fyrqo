/**
 * A server in Duoryn (RFC 0046, step 8): the endpoints compiled from TypeScript, the checks of their schemas, the app's
 * `.duo` functions, and a generated main with the routes. What it does not answer itself goes to the app's JavaScript on a
 * local socket.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { EnvOptions } from '#compiler'
import {
  CALLS,
  type DuoCallable,
  duorynServer,
  ENDPOINT_NEEDS,
  GIVEN,
  type GivenConstant,
  givenCode,
  type HookFile,
  type Images,
  LANGUAGES,
  lastingIn,
  listText,
  NO_SERVER,
  number,
  type PageFile,
  type Pages,
  SEARCH_OF,
  type ServerText,
  type Speech,
  text,
  waitingIn,
} from '#compiler/duoryn'
import {
  CACHE_PAGE,
  FETCH_REDIRECTS,
  FETCH_RESPONSE_BYTES,
  FETCH_TIMEOUT,
  FETCH_USER_AGENT,
  PROFILE_TOKEN_ENV,
} from '#config/defaults'
import {
  DUORYN_ALL_BEHIND,
  DUORYN_BEGUN,
  DUORYN_BEHIND,
  DUORYN_COPIES,
  DUORYN_FILE_KEPT,
  DUORYN_FILE_TABLE,
  DUORYN_FILES,
  DUORYN_FILES_KEPT_ENV,
} from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import { STATUS_TITLES } from '#config/http'
import type { TrailingSlash } from '#config/paths'
import { checkedByLibrary, onlyInJavaScript } from '#openapi/portable'
import { byPrecedence } from '#router/match'
import type { FetchOptions, I18nOptions, PreferencesOptions } from '#spec'
import { callables, type Json } from './duo-callables.ts'
import {
  compileDuo,
  compileDuoProgram,
  type DuoConfig,
  type DuoOutput,
  duoSources,
} from './duo-compiler.ts'
import {
  type AppHooks,
  asksFor,
  calledCode,
  type HooksByRoute,
  lastOf,
  STATE,
} from './duo-hooks.ts'
import { limitsCode, type ServedLimits, trustCode } from './duo-limits.ts'
import { inLanguage, languageCode, SPOKEN_ROUTE } from './duo-locale.ts'
import { type Notes, notesCode, notesShared } from './duo-notes.ts'
import { hasImages, ISLAND_SCRIPTS, PageTexts, pageCode, preferencesCode } from './duo-pages.ts'
import { partsOf } from './duo-parts.ts'
import type { ServedIslands, ServedRoute, SessionConfig } from './duo-routes.ts'
import { rulesCode } from './duo-rules.ts'
import { REFUSED_SEARCH, responseCheck, runner, searchCode, searchRefused } from './duo-runner.ts'
import { filesCode, type Packs } from './duo-serving.ts'
import { helpers, LIMITED, start } from './duo-start.ts'
import { duoFile } from './duo-types.ts'
import { type Versions, versionRoute, versionsCode } from './duo-versions.ts'
import { checksOf } from './validator-code.ts'
import { duorynCheck, hasNoCheck } from './validator-duoryn.ts'
import { SureChecks } from './validator-duoryn-sure.ts'
import type { CheckNode } from './validator-nodes.ts'

/** Whether a pattern is the one address that it stands for, which no URL parser changes. */
const isPlainPath = (pattern: string): boolean => /^(?:\/[\w~-][\w.~-]*)+$/.test(pattern)

/** What the generated main is made of besides the endpoints. */
export interface MainParts {
  /** The routes of the whole app: the more exact of two goes first, whoever answers it. */
  readonly patterns: readonly string[]
  /** The routes that Duoryn answers. */
  readonly routes: readonly ServedRoute[]
  readonly operations: Json
  readonly islands?: ServedIslands | undefined
  readonly duo: { modules: number; code: readonly string[]; needs: readonly string[] }
  readonly bodyLimit: number
  /** Milliseconds for one answer. */
  readonly timeout: number
  /** The headers that `security.report` compares on pages, in an app with it. */
  readonly compared?: readonly string[] | undefined
  /** The file with the app's hooks, and which of them run around its routes. */
  readonly hooks?: AppHooks | undefined
  /** The app hears of errors (`handleError`), which only its JavaScript can tell it. */
  readonly told?: boolean
  /** The app's JavaScript runs beside the program, and says what constants are that only it can work out. */
  readonly gives?: boolean
  /** The app has `init`, which its JavaScript runs: nothing of the app answers before. */
  readonly begins?: boolean
  /** Which answers are compressed (`compression()`). */
  readonly packs?: Packs | undefined
  /** Who has the token of `profile()` is told the times of a request, by the JavaScript. */
  readonly profiled?: boolean
  /** What it notes of its requests (`requestId()`, `logs()`). */
  readonly notes?: Notes | undefined
  /** `api.version`, and the endpoints that the program may answer by it. */
  readonly versions?: Versions | undefined
  /** What the build has made of routes is the same for each request, so the program sends it. */
  readonly made?: boolean
  /** Its answers have a tag (`etag()`). */
  readonly tags?: boolean
  /** A query that does not fit the `search` of its route is refused (`routes.invalidSearch`). */
  readonly refusesSearch?: boolean
  /** `app.trailingSlash`. */
  readonly slashes: TrailingSlash
  /** The images that the build knows. */
  readonly images?: Images | undefined
  /** The app's reader preferences, in one that has some. */
  readonly preferences?: PreferencesOptions | undefined
  /** The app's sessions. */
  readonly session?: SessionConfig | undefined
  /** The rate limits that the program counts. */
  readonly limits?: ServedLimits | undefined
  /** The values that are part of the build (`import.meta.env`). */
  readonly env?: EnvOptions | undefined
  /** The language of the app (`app.lang`). */
  readonly lang?: string | undefined
  /** `i18n`, in an app with it. */
  readonly i18n?: I18nOptions | undefined
  /** What the app says in its languages. */
  readonly speech?: Speech | undefined
  /** `server.fetch`. */
  readonly calls?: FetchOptions | undefined
  /** `duoryn.workers`. Without it, what starts the program knows the processors. */
  readonly workers: number | undefined
  /** `duoryn.waiting`. Without it, what starts the program knows the memory. */
  readonly waiting: number | undefined
  /** It sends the app's files itself. */
  readonly files: boolean
  /** The app has pages, so who asks for HTML gets an error as a page: from the JavaScript. */
  readonly paged: boolean
  /** Browsers may have made pages of this app ahead: an answer to a change lets go of them. */
  readonly ahead: boolean
  /** What answers the requests that the program passes on. */
  readonly behind: Behind
}

/** The server behind the program: its name in the log, and what starts the two. */
export interface Behind {
  readonly name: string
  readonly start: string
}

/** For each route, the methods that this program answers and the function for each. */
type OwnRoutes = readonly (readonly {
  method: string
  name: string
  page?: boolean
  /** Of a page: no other part of it has a loader that has its say before a redirect. */
  alone?: boolean
  /** Of an endpoint: it does more than answer. */
  acts?: boolean | undefined
  /** Hooks of its own `route()` stand around it. */
  inner?: boolean
}[])[]

/** The functions of the hooks of an endpoint's own `route()`. */
const innerOf = ({ own }: ServerText['endpoints'][number]): string[] =>
  own ? [...own.before, ...own.after].map(({ name }) => name) : []

const asks = (method: string): string => (method === 'GET' ? '"GET", "HEAD"' : text(method))

/** A function that tells whether a method of a route is one of those with `is`. */
function whetherOf(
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
function whether(
  name: string,
  own: OwnRoutes,
  is: (one: OwnRoutes[number][number]) => unknown,
): string {
  const some = own.flatMap((all, i) => (all.some(is) ? [i] : []))
  const known = some.map((i) => `${i} { true }`).join(' ')
  return `private fn ${name}(route: Int) -> Bool { return match route { ${known} else { false } } }`
}

function callsOf(own: OwnRoutes, hooks: boolean): string {
  const given = hooks ? `asked, ${STATE}, request` : 'asked, request'
  return own
    .flatMap((all, i) => {
      const calls = all.map((e) => {
        const answer = `${e.name}(${given})?`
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

/** `server.fetch` for `calls.duo`. */
const callsCode = ({ timeoutMs, responseBytes, redirects, allow }: FetchOptions = {}): string =>
  `private const ${CALLS}: Calls = Calls { timeout: ${timeoutMs ?? FETCH_TIMEOUT}, most: ${responseBytes ?? FETCH_RESPONSE_BYTES}, hops: ${redirects ?? FETCH_REDIRECTS}, any: ${!allow}, allow: ${listText((allow ?? []).map((host) => host.toLowerCase()))}, agent: ${text(FETCH_USER_AGENT)} }`

/** The functions that answer the routes `sorted`, and which of them answers what. */
function runnersOf(
  sorted: readonly string[],
  endpoints: ServerText['endpoints'],
  parts: Pick<MainParts, 'routes' | 'timeout'> & {
    uses: string
    lasts: (name: string) => boolean
    hooks: boolean
    images: boolean
  },
  {
    operations,
    roots,
    sure,
  }: { operations: Json; roots: ReadonlyMap<string, string>; sure: SureChecks },
): { own: OwnRoutes; runners: string[] } {
  const { routes, timeout, uses, lasts, hooks, images } = parts
  const runners: string[] = []
  const texts = new PageTexts()
  const own = sorted.map((pattern, i) => {
    const { file, page, rules } = routes.find((route) => route.pattern === pattern) ?? {}
    if (page) {
      const made = endpoints.find((e) => e.file === file)
      if (!made) return []
      const name = `page_${i}`
      const all = [...(made.layouts ?? []), made.name]
      const limit = timeout > 0 && all.some(lasts) ? `timeLimit(${timeout})` : ''
      runners.push(
        pageCode(name, all, page.frame, {
          cache: rules?.get('GET')?.cache ?? CACHE_PAGE,
          uses,
          limit,
          search: searchCode(operations[`${SEARCH_OF} ${pattern}`], roots, made.inputs),
          islands: made.islands,
          hooks,
          texts,
          images,
        }),
      )
      const loaders = page.parts.filter(({ loader }) => loader)
      return [{ method: 'GET', name, page: true, alone: loaders.length < 2 }]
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
        const search = searchCode(operations[`${SEARCH_OF} ${pattern}`], roots, endpoint.inputs)
        const more = { timeout, lasts: lasting, hooks, cache, search }
        const operation = `${method} ${pattern}`
        const check = responseCheck(name, made, operation, all.responses, roots, { uses, hooks })
        runners.push(runner(check ? made : name, endpoint, all, roots, sure, uses, more))
        if (check) runners.push(check)
        return { method, name, acts: endpoint.acts, inner: endpoint.own !== undefined }
      })
  })
  return { own, runners: [...texts.code(), ...runners] }
}

/** What the program may do: its own effects and those of the app's `.duo` files. Calls to other servers and new ids need `random`. */
const effectsOf = (needs: readonly string[], random: boolean): string => {
  const own = ['clock', 'connect', 'console', 'env', 'files', 'net', 'workspace']
  return [...new Set([...own, ...needs, ...(random ? ['random'] : [])])].sort().join(', ')
}

/** What the layouts and the own files of the routes `sorted` have around them. */
const hooksByRoute = (
  sorted: readonly string[],
  routes: readonly ServedRoute[],
  endpoints: ServerText['endpoints'],
): HooksByRoute =>
  new Map(
    sorted.flatMap((pattern, i) => {
      const file = routes.find((route) => route.pattern === pattern)?.file
      const hooks = endpoints.find((one) => one.file === file)?.hooks
      return hooks ? [[i, hooks] as const] : []
    }),
  )

/** The constant of the main with the token of `profile()`. */
const TIMED = 'PROFILE_TOKEN'

/** The constant of the main with the keys of the sessions. */
const SESSION_KEYS = 'SESSION_KEYS'

/** Reads the session of the request. The JavaScript gets the request when it has to look, and writes a cookie anew. */
const visitCode = (
  { cookie, maxAge, idle }: SessionConfig,
  seen: string,
): string => `    var asked = came
    match visitOf(${SESSION_KEYS}, ${text(cookie)}, ${number(maxAge)}, ${number(Math.floor(idle / 4))}) { Some(visit) { asked.visit = visit } None { return inTurn(request, ${seen}) } }
`

const REFUSED = `private fn title(status: Int) -> Text { return match status { ${Object.entries(
  STATUS_TITLES,
)
  .map(([status, title]) => `${status} { ${text(title)} }`)
  .join(' ')} else { "Error" } } }

private fn refused(status: Int, detail: Text) -> Response uses net {
    responseHeader("cache-control", "no-store")
    return failure(status, title(status), detail).response
}`

/** The modules of the main beside those that each has. */
function usedBy(
  { versions, packs, session, limits, notes, tags, profiled, routes, duo, i18n }: MainParts,
  code: {
    modules: readonly string[]
    matches: boolean
    calls: boolean
    live: boolean
    images: boolean
  },
): string {
  const { modules } = code
  const names = [
    ...(versions ? ['versions'] : []),
    ...(!modules.includes('pattern') && (packs || i18n || code.matches) ? ['pattern'] : []),
    ...(i18n ? ['locale'] : []),
    ...(code.calls ? ['calls'] : []),
    ...(code.live ? ['islands'] : []),
    ...(code.images ? ['images'] : []),
    ...(session ? ['session'] : []),
    ...(limits || notes ? ['limits'] : []),
    ...(notes ? ['logs'] : []),
    ...(notes?.counts ? ['counts'] : []),
    ...(notes?.traces ? ['traces'] : []),
    ...(tags ? ['tags'] : []),
    ...(packs ? ['packed'] : []),
    ...(profiled ? ['crypto'] : []),
    ...new Set([...modules, ...(routes.some(({ page }) => page) ? ['web'] : [])]),
    ...Array.from({ length: duo.modules }, (_, i) => `m${i}`),
  ]
  return names.map((name) => `use ${name}`).join('\n')
}

/** The constants of the main that its workers share: each makes those anew that are not there when it starts. */
const sharedIn = (
  { files, session, limits, notes, i18n }: MainParts,
  given: ServerText['given'],
  scripts: unknown,
): string[] => [
  'ROUTES',
  'NAMES',
  'PATTERNS',
  'FOLDERS',
  'PLACES',
  'BEHIND',
  'OPEN',
  ...(files ? ['FILES'] : []),
  ...(given.length ? [GIVEN, ...given.map((one) => one.own)] : []),
  ...(scripts ? [ISLAND_SCRIPTS] : []),
  ...(session ? [SESSION_KEYS] : []),
  ...(limits ? ['LIMITED'] : []),
  ...(limits || notes ? ['TRUST'] : []),
  ...(notes ? notesShared(notes) : []),
  ...(i18n ? [LANGUAGES] : []),
]

/** The way to a route without parameters. */
const PLACED = (at: 'path' | 'sent'): string => `    let place = PLACES.getOr(${at}, -1)
    if place >= 0 { return routed(place, askedFor(${at}, request.method, emptyList<Text>(), emptyList<Option<Text>>()), request) }
`

/** The way from the `path` to a route. */
const MATCHED = `    match matchPath(ROUTES, path) {
        Err(_reason) { return inTurn(request, "") }
        Ok(found) {
            match found {
                None { return inTurn(request, "") }
                Some(at) { return routed(at.route, askedFor(path, request.method, NAMES[at.route], at.params), request) }
            }
        }
    }
`

/** `app.trailingSlash`: the `path` that routes see. The JavaScript sends a visitor to the other form. */
const PATHS: Readonly<Record<TrailingSlash, string>> = {
  never:
    '    let path = webPath(sent)\n    if withoutSlash(path).isSome() { return inTurn(request, "") }\n',
  ignore: '    let path = barePath(webPath(sent))\n',
  always:
    '    let slashed = webPath(sent)\n    if !hasItsSlash(slashed) { return inTurn(request, "") }\n    let path = barePath(slashed)\n',
}

/** The way from the address that was `sent` to a route. */
function routeCode({
  i18n,
  versions,
  slashes,
}: Pick<ServerParts, 'i18n' | 'versions' | 'slashes'>): string {
  const path = PATHS[slashes]
  if (versions)
    return (
      path + versionRoute(i18n !== undefined) + (i18n ? SPOKEN_ROUTE : PLACED('path') + MATCHED)
    )
  if (i18n) return path + SPOKEN_ROUTE
  // Most addresses are looked up as they were sent.
  return slashes === 'always' ? path + PLACED('path') + MATCHED : PLACED('sent') + path + MATCHED
}

/** The constants with the patterns `sorted`, by the number of a route. */
function placesCode(sorted: readonly string[], routes: readonly ServedRoute[]): string {
  const matched = sorted.map(partsOf)
  const folderOf = (pattern: string): string =>
    routes.find((one) => one.pattern === pattern)?.id ?? pattern.slice(1)
  return `private const ROUTES: List<List<Part>> = [${matched.map((p) => p.parts).join(', ')}]
private const NAMES: List<List<Text>> = [${matched.map((p) => listText(p.names)).join(', ')}]
private const PATTERNS: List<Text> = ${listText(sorted)}
/// Their folders, by which the log names them.
private const FOLDERS: List<Text> = ${listText(sorted.map(folderOf))}
/// Where the addresses without parameters lead, as \`matchPath\` says: they are looked up as they are sent.
private const PLACES: Map<Text, Int> = placesOf(ROUTES, ${listText(sorted.filter(isPlainPath))})`
}

/** The generated main of the server. */
export function serverMain(
  { code, modules, endpoints, hooks, given }: Omit<ServerText, 'losses' | 'stays'>,
  parts: MainParts,
): string {
  const { patterns, routes, operations, duo, bodyLimit, workers, paged, files, behind } = parts
  const { limits, i18n, notes } = parts
  const trust = limits?.trust ?? notes?.trust
  /** What the program has counted for the request, for the server behind it. */
  const seen = limits ? 'counts.seen' : '""'
  const asks = new RegExp(`\\bcallOut(?:All)?\\(${CALLS}, `).test(code)
  const wants = asksFor(code)
  const random = asks || wants.id || notes !== undefined || code.includes('js_uuid()')
  const uses = effectsOf(duo.needs, random)
  const lasts = lastingIn(code)
  const images = hasImages(code)
  /** What the route answers is in the language of the request, unless `handle` around it has seen to that. */
  const spoken = (answer: string): string => (i18n && !hooks.handle ? inLanguage(answer) : answer)
  const sent = (answer: string): string => {
    const own = `own(route, request, ${answer})`
    return limits ? `limited(${own}, counts)` : own
  }
  const elements = routes.some(({ page }) => page?.frame.elements.length)
  const live = elements || endpoints.some(({ islands }) => islands)
  const scripts =
    (elements || endpoints.some(({ islands }) => islands === 'load')) && parts.islands?.scripts
  const nodes = new Map<string, CheckNode>()
  const write = (name: string, node: CheckNode): string => {
    nodes.set(name, node)
    return duorynCheck(name, node)
  }
  const { emitted, roots } = checksOf(operations, write, hasNoCheck)
  const sorted = [...patterns].sort(byPrecedence)
  const checks = { operations, roots, sure: new SureChecks(nodes) }
  const around = hooksByRoute(sorted, routes, endpoints)
  const searched = parts.refusesSearch
    ? searchRefused(sorted, (pattern) => operations[`${SEARCH_OF} ${pattern}`], roots)
    : undefined
  const { own, runners } = runnersOf(
    sorted,
    endpoints,
    { ...parts, uses, lasts, hooks: hooks.locals, images },
    checks,
  )
  return `// Generated by fyrqo. Do not edit.
use http
use web
use server
use pass
use files
use gate
${usedBy(parts, { modules, matches: [...emitted, ...checks.sure.code].some((one) => one.includes('matches(pattern(')), calls: asks || wants.body, live, images })}

${parts.preferences ? `${preferencesCode(parts.preferences)}\n\n` : ''}${asks ? `${callsCode(parts.calls)}\n\n` : ''}${scripts ? `${scripts}\n\n` : ''}${code.replaceAll(ENDPOINT_NEEDS, uses)}
${
  i18n
    ? `${languageCode(i18n).replaceAll(ENDPOINT_NEEDS, uses)}
`
    : ''
}${[...duo.code, ...emitted, ...checks.sure.code, ...runners].join('\n\n')}

${placesCode(sorted, routes)}
${parts.begins ? `private const BEGINS: Text uses env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_BEGUN}"\n` : ''}private const ALL_BEHIND: Bool uses env = environment("${DUORYN_ALL_BEHIND}").getOr("") != ""
${parts.session ? `private const ${SESSION_KEYS}: List<Bytes> uses env = sessionKeys(${text(parts.session.secretEnv)})\n` : ''}${parts.profiled ? `/// The token of \`profile()\`.\nprivate const ${TIMED}: Text uses env = environment(${text(PROFILE_TOKEN_ENV)}).getOr("")\n` : ''}${givenCode(given)}${files ? `private const FILES: FileTable uses clock, env, files = fileTable(environment("${DUORYN_FILES}").getOr(""), environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_FILE_TABLE}", environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_COPIES}", ${DUORYN_FILE_KEPT}, parseInt(environment("${DUORYN_FILES_KEPT_ENV}").getOr("")).getOr(0), ${parts.made ? '!ALL_BEHIND' : 'false'})\n` : ''}
${REFUSED}

/// Whether an endpoint in this program answers. The JavaScript has the others.
${whetherOf('isMine', own, () => true)}
${whether('isPage', own, ({ page }) => page)}
${whether('isAlone', own, ({ alone }) => alone)}
${lastOf(hooks, around).some((hook) => hook.throws) || [...around.values()].some((one) => one.after.length) ? `/// Whether it does something that must not be done twice.\n${whetherOf('isOnce', own, ({ acts }) => acts)}\n` : ''}
${calledCode({
  hooks,
  routes: around,
  calls: callsOf(own, hooks.locals),
  asks: wants,
  spoken: i18n !== undefined,
  noted: notes,
  ids: sorted,
  uses,
  limit: (all) => (parts.timeout > 0 && all.some(lasts) ? `timeLimit(${parts.timeout})` : ''),
})}

${trust ? trustCode(trust) : ''}${limits ? limitsCode(limits, sorted) + LIMITED : ''}${rulesCode(sorted.map((pattern) => routes.find((r) => r.pattern === pattern)?.rules))}

${parts.versions ? `${versionsCode(parts.versions, sorted)}\n` : ''}${searched ? `${searched}\n\n` : ''}${helpers(parts, uses)}

/// The answer of this program to a request for one of its routes.
private fn routed(route: Int, ${parts.session ? 'came' : 'asked'}: Asked, request: Request) -> Response uses ${uses} {
${notes ? '    takesRoute(route)\n' : ''}${searched ? `    if ${REFUSED_SEARCH}(route) { return inTurn(request, "") }\n` : ''}${limits ? '    let counts = countedFor(route, request.method)\n    if counts.over || isElsewhere(request) { return inTurn(request, counts.seen) }\n' : ''}    if !isMine(route, request.method) || !mayAsk(route, request.method)${wants.site || (paged && (i18n ? !i18n.site : parts.slashes === 'ignore')) ? ' || !isSite(askedHost())' : ''} || request.body.len > mostOf(route, request.method) { return inTurn(request, ${seen}) }
${parts.session ? visitCode(parts.session, seen) : ''}${paged ? `    // An endpoint runs once, so who has to answer its error is known before: a browser gets a page.\n    if !isPage(route) && requestHeader("accept").contains("text/html") { return inTurn(request, ${seen}) }\n` : ''}    var slow = TARGET > 0 && isSlow(route)
    if slow { match mayCalculate(route, PATIENCE, MOST) { Some(calculates) { slow = calculates } None { return full() } } }
    if !slow && !hasTurn(false) { return full() }
    let begun = if TARGET > 0 { monotonicNanos() } else { 0 }
    let since = if TARGET > 0 { awakeBefore(route) } else { emptyList<Int>() }
    let made = called(route, asked, request)
    if TARGET > 0 { hasTaken(route, slow, begun, since) }
    match made {
        Ok(one) { match one { Some(response) { return ${sent(spoken('response'))} } None { return inTurn(request, ${seen}) } } }
        Err(reason) { match failed(route, reason) { Some(answer) { return ${sent(i18n ? inLanguage('answer') : 'answer')} } None { return beside(request, ${seen}) } } }
    }
}

/// Whether only the JavaScript may look at what was sent.
private fn isElsewhere(request: Request) -> Bool uses net { return isForm(request.method) && (request.body.len > 0 || mayCross()) }

${notes ? `${notesCode(notes, uses)}\n\nprivate fn answered` : 'fn answer'}(request: Request) -> Response uses ${uses} {
    if bodyTooLarge() { return failure(413, title(413), "Request body is larger than ${bodyLimit} bytes").response }
    let target = requestTarget()
    let sent = target.slice(0, target.indexOf("?"))
${parts.profiled ? `    if ${TIMED} != "" && sameSecret(requestHeader("authorization").asBytes(), ("Bearer " + ${TIMED}).asBytes()) { return inTurn(request, "") }\n` : ''}${notes?.counts ? '    if COUNTED.tryGet(2).getOr("") == sent { tellCounts(COUNTS_FILE, BOUNDS, PATTERNS, 1) }\n' : ''}    // Health checks and their like never wait, and only the server beside knows their answers.
    if OPEN.contains(sent) { return beside(request, "") }
${files ? filesCode(parts.packs, i18n, parts.slashes) : ''}${parts.begins ? '    if !hasBegun(BEGINS) { return beside(request, "") }\n' : ''}    // Another form of an address, and a form that a page has sent, are the app's to look at.
    if ALL_BEHIND${limits ? '' : ' || isElsewhere(request)'} { return inTurn(request, "") }
${routeCode(parts)}}

${start(workers, bodyLimit, behind, uses, sharedIn(parts, given, scripts), parts)}
`
}

/** A part of the server that is no generated code. */
const part = (name: string): string =>
  readFileSync(join(import.meta.dir, '../compiler/duoryn/server', name), 'utf8')

/** Why the input or the answers of an endpoint can't be checked in Duoryn, by the pattern of its route. */
function unchecked(operations: Json): Map<string, string> {
  const skip = (schema: Json): boolean => checkedByLibrary(schema) || hasNoCheck(schema)
  const { roots } = checksOf(operations, duorynCheck, skip)
  const why = new Map<string, string>()
  for (const [name, schemas] of Object.entries(operations)) {
    if (!isRecord(schemas)) continue
    const said = isRecord(schemas.responses) ? Object.values(schemas.responses) : []
    const given = [
      ...['params', 'query', 'body'].map((at) => schemas[at]).filter(isRecord),
      ...said.filter(isRecord).filter((schema) => Object.keys(schema).length),
    ]
    const reason =
      onlyInJavaScript({ [name]: schemas }) ??
      (given.every((schema) => roots.has(JSON.stringify(schema)))
        ? undefined
        : 'a schema of it has no check in Duoryn')
    if (reason) why.set(name.slice(name.indexOf(' ') + 1), reason)
  }
  return why
}

/** What a build of the server gives. */
export interface DuoServer {
  /** The program. */
  readonly file: string
  /** What it answers itself: `GET /users/[id]`. */
  readonly answers: readonly string[]
  /** The places in the code where the program leaves a request to the JavaScript, and why. */
  readonly losses: readonly string[]
  /** What of `routes` stays JavaScript, and why. */
  readonly stays: readonly { readonly pattern: string; readonly why: string }[]
  /** Why none of `routes` has a form: a hook, which runs before all of them, has none. */
  readonly around: string | undefined
  /** What the JavaScript beside it has to say when it starts. */
  readonly given: readonly GivenConstant[]
}

/** The pages among the routes, with the text of their files. */
function pagesIn(
  root: string,
  routes: readonly ServedRoute[],
  islands: ServedIslands | undefined,
): Pages {
  const files: [string, PageFile & { text: string }][] = []
  const pages: { page: string; layouts: string[] }[] = []
  for (const { file, page } of routes) {
    if (!page) continue
    for (const part of page.parts)
      files.push([part.file, { ...part, text: readFileSync(part.file, 'utf8') }])
    pages.push({ page: file, layouts: page.parts.slice(0, -1).map((part) => part.file) })
  }
  const urls = (file: string): string | undefined =>
    islands?.urls[relative(root, file).replaceAll('\\', '/')]
  return { files: new Map(files), routes: pages, urls }
}

/** What the program answers itself and what stays with the server behind it, before there is a program. */
export type DuoReading = Omit<DuoServer, 'file'>

type ServerParts = Omit<MainParts, 'duo'>

const duoFiles = (config: DuoConfig, names: readonly string[]): Promise<DuoOutput[]> =>
  Promise.all(names.map((name) => compileDuo(config, duoFile(config, name))))

/** What the build of a server would say of the app, without the program. */
export async function checkDuoServer(config: DuoConfig, parts: ServerParts): Promise<DuoReading> {
  const { says } = await readDuoServer(
    config.root,
    parts,
    async (names) => callables(await duoFiles(config, names)).all,
  )
  return says
}

/** Reads the endpoints and pages of `routes`, and compiles those that have a form in Duoryn. `called`: gives the functions of `.duo` files. */
async function readDuoServer(
  root: string,
  { routes, ...parts }: ServerParts,
  called: (names: readonly string[]) => Promise<readonly DuoCallable[]>,
): Promise<{ compiled: ServerText; tried: readonly ServedRoute[]; says: DuoReading }> {
  const without = unchecked(parts.operations)
  const tried = routes.filter(({ pattern }) => !without.has(pattern))
  const pages = pagesIn(root, tried, parts.islands)
  const sources = new Map(
    tried.flatMap(({ file, page }) => (page ? [] : [[file, readFileSync(file, 'utf8')] as const])),
  )
  const read = ({ file, lists, method }: AppHooks): HookFile => ({
    file,
    lists,
    method,
    text: readFileSync(file, 'utf8'),
  })
  const compiled: ServerText = tried.length
    ? await duorynServer(root, sources, called, pages, {
        perHost: !!parts.calls?.connectionsPerHost,
        compared: parts.compared && new Set(parts.compared),
        told: parts.told,
        gives: parts.gives,
        session: parts.session !== undefined,
        env: parts.env,
        lang: parts.lang,
        speech: parts.speech,
        preferences: parts.preferences?.declared?.map(({ name }) => name),
        images: parts.images,
        schemas: (file, method) => {
          const route = tried.find((one) => one.file === file)
          const schemas = route && parts.operations[`${method} ${route.pattern}`]
          return isRecord(schemas) ? schemas : undefined
        },
        hooks: parts.hooks && read(parts.hooks),
        asked: new Map(
          tried.flatMap(({ file, asked }) => (asked ? [[file, asked.map(read)] as const] : [])),
        ),
      })
    : NO_SERVER
  const { stays, around, closed } = compiled
  const waits = waitingIn(compiled.code)
  /** The files whose time to answer can be over, by the route. */
  const timed = new Map(
    tried
      .filter(({ file, rules }) =>
        compiled.endpoints.some(
          (e) =>
            e.file === file &&
            rules?.get(e.method)?.timed &&
            [e.name, ...(e.layouts ?? []), ...innerOf(e)].some(waits),
        ),
      )
      .map(({ file, pattern }) => [file, pattern]),
  )
  const endpoints = compiled.endpoints.filter(({ file }) => !timed.has(file))
  const patternOf = (of: string): string => tried.find((r) => r.file === of)?.pattern ?? of
  const [first] = around ?? []
  const says: DuoReading = {
    given: compiled.given,
    losses: [
      ...new Set(
        [...compiled.losses]
          .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))
          .map((error) => `${relative(root, error.file)}, line ${error.line}: ${error.reason}`),
      ),
    ],
    around:
      first &&
      `${relative(root, first.file)}, line ${first.line}: ${first.reason.replace(/\.$/, '')}`,
    answers: endpoints.map((e) => `${e.method} ${patternOf(e.file)}`),
    stays: [
      ...[...timed.values()].map((pattern) => ({
        pattern,
        why: 'a rule for `timeout`, and it waits for a call',
      })),
      ...routes.flatMap(({ pattern, file: of, page }) => {
        const why = without.get(pattern)
        if (why) return [{ pattern, why }]
        // The first reason of a file that has no other: one is enough to know where to look.
        const files = page ? page.parts.map((part) => part.file) : [of]
        const error = stays.find((e) => files.includes(e.file)) ?? closed?.get(of)
        if (!error) return []
        const where = error.file === of ? '' : `${relative(root, error.file)}, `
        return [{ pattern, why: `${where}line ${error.line}: ${error.reason}` }]
      }),
    ],
  }
  return { compiled: { ...compiled, endpoints }, tried, says }
}

/** Compiles the server: the endpoints and pages that have a form in Duoryn, and the way to the JavaScript for the rest. */
export async function buildDuoServer(config: DuoConfig, parts: ServerParts): Promise<DuoServer> {
  let files: readonly DuoOutput[] = []
  let code: readonly string[] = []
  const { compiled, tried, says } = await readDuoServer(config.root, parts, async (names) => {
    files = await duoFiles(config, names)
    const made = callables(files)
    code = made.code
    return made.all
  })
  const needs = files.flatMap((file) => file.functions.flatMap((fn) => fn.needs))
  const duo = { modules: files.length, code, needs }
  const main = serverMain(compiled, { ...parts, routes: tried, duo })
  const file = await compileDuoProgram(
    config,
    'server',
    (from) => ({
      'main.duo': main,
      'server.duo': part('server.duo'),
      'pass.duo': part('pass.duo'),
      'files.duo': part('files.duo'),
      'gate.duo': part('gate.duo'),
      'calls.duo': part('calls.duo'),
      'islands.duo': part('islands.duo'),
      'images.duo': part('images.duo'),
      'limits.duo': part('limits.duo'),
      'logs.duo': part('logs.duo'),
      'counts.duo': part('counts.duo'),
      'traces.duo': part('traces.duo'),
      'locale.duo': part('locale.duo'),
      'session.duo': part('session.duo'),
      'tags.duo': part('tags.duo'),
      'packed.duo': part('packed.duo'),
      'versions.duo': part('versions.duo'),
      'duoryn.toml': `[dependencies]\n${files
        .map((file, i) => {
          const uses = [...new Set(file.functions.flatMap((fn) => fn.needs))].sort()
          const allowed = uses.length ? `, uses = [${uses.map(text).join(', ')}]` : ''
          return `m${i} = { path = ${text(relative(from, duoFile(config, file.name)).replaceAll('\\', '/'))}${allowed} }\n`
        })
        .join('')}`,
    }),
    'main.duo',
    new Map(files.flatMap((file) => [...duoSources(duoFile(config, file.name))])),
  )
  return { file, ...says }
}
