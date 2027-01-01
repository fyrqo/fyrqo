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
  type NativeSource,
  NO_SERVER,
  type PageFile,
  type Pages,
  SEARCH_OF,
  type ServerText,
  type Speech,
  text,
  waitingIn,
} from '#compiler/duoryn'
import {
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
import { compileDuo, compileDuoProgram, type DuoConfig, type DuoOutput } from './duo-compiler.ts'
import { type ErrorPages, errorsCode, nowhereCode } from './duo-error-pages.ts'
import {
  halvesCode,
  keyedCode,
  type Place,
  placesIn,
  type Shared,
  searchOf,
  uncheckedOf,
} from './duo-halves.ts'
import { type AppHooks, asksFor, calledCode, type HooksByRoute, lastOf } from './duo-hooks.ts'
import { KEPT_CODE, SHELF_SHARED, shelfCode, shelvesCode } from './duo-kept.ts'
import { limitsCode, type ServedLimits, type Trusted, trustCode } from './duo-limits.ts'
import { inLanguage, languageCode, spokenRoute } from './duo-locale.ts'
import { type DuoModules, duoModules } from './duo-modules.ts'
import { type NativeFile, nativesOf } from './duo-natives.ts'
import { idCode, type Notes, notesCode, notesShared } from './duo-notes.ts'
import { callsOf, DRAWN, innerOf, runnersOf, whether, whetherOf } from './duo-own.ts'
import { hasImages, ISLAND_SCRIPTS, preferencesCode } from './duo-pages.ts'
import { partsOf } from './duo-parts.ts'
import { readingOf } from './duo-reading.ts'
import type { ServedIslands, ServedRoute, SessionConfig } from './duo-routes.ts'
import { rulesCode } from './duo-rules.ts'
import { REFUSED_SEARCH, searchRefused } from './duo-runner.ts'
import { filesCode, type Packs } from './duo-serving.ts'
import { answering, SESSION_KEYS, sessionCode, visitCode } from './duo-session.ts'
import { type Behind, helpers, LIMITED, start } from './duo-start.ts'
import { duoFile } from './duo-types.ts'
import { type Versions, versionRoute, versionsCode } from './duo-versions.ts'
import type { System } from './languages/systems.ts'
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
  /** The addresses with a page and an endpoint. */
  readonly shared?: ReadonlyMap<string, Shared>
  readonly operations: Json
  readonly islands?: ServedIslands | undefined
  readonly duo: DuoModules
  readonly bodyLimit: number
  /** Milliseconds for one answer. */
  readonly timeout: number
  /** The headers that `security.report` compares on pages, in an app with it. */
  readonly compared?: readonly string[] | undefined
  /** The file with the app's hooks, and which of them run around its routes. */
  readonly hooks?: AppHooks | undefined
  /** The app has no `audit` in its hooks, so an event of `ctx.audit()` is a line in the log. */
  readonly audits?: boolean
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
  /** What a proxy is believed: nothing where this is not set. */
  readonly trust?: Trusted
  /** `api.version`, and the endpoints that the program may answer by it. */
  readonly versions?: Versions | undefined
  /** What the build has made of routes is the same for each request, so the program sends it. */
  readonly made?: boolean
  /** Its answers have a tag (`etag()`). */
  readonly tags?: boolean
  /** A query that does not fit the `search` of its route is refused (`routes.invalidSearch`). */
  readonly refusesSearch?: boolean
  /** The pages of errors that it draws. */
  readonly errors?: ErrorPages | undefined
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

/** `server.fetch` for `calls.duo`. */
const callsCode = ({ timeoutMs, responseBytes, redirects, allow }: FetchOptions = {}): string =>
  `private const ${CALLS}: Calls = Calls { timeout: ${timeoutMs ?? FETCH_TIMEOUT}, most: ${responseBytes ?? FETCH_RESPONSE_BYTES}, hops: ${redirects ?? FETCH_REDIRECTS}, any: ${!allow}, allow: ${listText((allow ?? []).map((host) => host.toLowerCase()))}, agent: ${text(FETCH_USER_AGENT)} }`

/** What the program may do: its own effects and those of the app's `.duo` files. Calls to other servers and new ids need `random`. */
const effectsOf = (needs: readonly string[], random: boolean): string => {
  const own = ['clock', 'connect', 'console', 'env', 'files', 'net', 'workspace']
  return [...new Set([...own, ...needs, ...(random ? ['random'] : [])])].sort().join(', ')
}

/** Whether it writes sessions, gives requests an id, or has code that asks for a random value. */
const drawsRandom = ({ session, notes }: MainParts, code: string): boolean =>
  session !== undefined || notes !== undefined || /\bjs_(uuid|random)\(/.test(code)

/** What the layouts and the own files of the routes of `places` have around them. */
const hooksByRoute = (places: readonly Place[], endpoints: ServerText['endpoints']): HooksByRoute =>
  new Map(
    places.flatMap(({ route }, i) => {
      const file = route?.file
      const hooks = endpoints.find((one) => one.file === file)?.hooks
      return hooks ? [[i, hooks] as const] : []
    }),
  )

/** The constant of the main with the token of `profile()`. */
const TIMED = 'PROFILE_TOKEN'

const REFUSED = `private fn title(status: Int) -> Text { return match status { ${Object.entries(
  STATUS_TITLES,
)
  .map(([status, title]) => `${status} { ${text(title)} }`)
  .join(' ')} else { "Error" } } }

private fn refused(status: Int, detail: Text) -> Response uses net {
    responseHeader("cache-control", "no-store")
    return failure(status, title(status), detail).response
}`

/** What a request gets before any code of the app sees it: where it was sent, and its session. */
const firstCode = (site: boolean, session: ServerParts['session'], seen: string): string =>
  `${site ? `    asked.site = askedSite()\n    if asked.site == "" { return inTurn(request, ${seen}) }\n` : ''}${session ? visitCode(seen) : ''}`

/** The modules of the main beside those that each has. */
function usedBy(
  { versions, packs, session, notes, tags, profiled, routes, duo, i18n }: MainParts,
  code: {
    modules: readonly string[]
    matches: boolean
    calls: boolean
    live: boolean
    images: boolean
    kept: boolean
    says: boolean
    trusts: boolean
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
    ...(code.kept ? ['shelf'] : []),
    ...(code.says ? ['lines'] : []),
    ...(session ? ['session'] : []),
    ...(code.trusts ? ['limits'] : []),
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
  trusts: boolean,
  given: ServerText['given'],
  scripts: unknown,
  kept: boolean,
): string[] => [
  'ROUTES',
  'NAMES',
  'PATTERNS',
  'FOLDERS',
  'PLACES',
  'BEHIND',
  'OPEN',
  ...(files ? ['FILES'] : []),
  ...(kept ? [SHELF_SHARED] : []),
  ...(given.length ? [GIVEN, ...given.map((one) => one.own)] : []),
  ...(scripts ? [ISLAND_SCRIPTS] : []),
  ...(session ? [SESSION_KEYS] : []),
  ...(limits ? ['LIMITED'] : []),
  ...(trusts ? ['TRUST'] : []),
  ...(notes ? notesShared(notes) : []),
  ...(i18n ? [LANGUAGES] : []),
]

/** The function that finds where a request was sent. */
const siteCode = (
  trust: Trusted | undefined,
): string => `/// Where a request was sent, or "" where only the JavaScript can say it.
private fn askedSite() -> Text uses net { return ${trust?.trustProxy ? 'siteOf(TRUST)' : 'ownSite()'} }

/// What the client router gets of an answer that leads elsewhere.
private fn toRouter(asked: Asked, answer: Answer, other: Bool) -> Answer uses net {
    return if mayLead(answer, other) { ledOn(answer, asked.method, askedSite(), other) } else { answer }
}

`

/** The way to a route without parameters. */
const PLACED = (at: 'path' | 'sent'): string => `    let place = PLACES.getOr(${at}, -1)
    if place >= 0 { return routed(place, askedFor(${at}, request.method, emptyList<Text>(), emptyList<Option<Text>>()), request) }
`

/** The way from the `path` to a route. */
const matched = (nowhere: unknown): string => `    match matchPath(ROUTES, path) {
        Err(_reason) { return inTurn(request, "") }
        Ok(found) {
            match found {
                None { return ${nowhere ? 'nowhere(request, path)' : 'inTurn(request, "")'} }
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
  errors,
}: Pick<ServerParts, 'i18n' | 'versions' | 'slashes' | 'errors'>): string {
  const path = PATHS[slashes]
  const MATCHED = matched(errors?.nowhere)
  const SPOKEN = spokenRoute(errors?.nowhere !== undefined)
  if (versions)
    return path + versionRoute(i18n !== undefined) + (i18n ? SPOKEN : PLACED('path') + MATCHED)
  if (i18n) return path + SPOKEN
  // Most addresses are looked up as they were sent.
  return slashes === 'always' ? path + PLACED('path') + MATCHED : PLACED('sent') + path + MATCHED
}

/** The constants with the patterns `sorted`, by the number of a route, and of the `places` after them. */
function placesCode(sorted: readonly string[], places: readonly Place[]): string {
  const matched = sorted.map(partsOf)
  const folderOf = ({ pattern, route }: Place): string =>
    (route ?? places.find((one) => one.pattern === pattern && one.route)?.route)?.id ??
    pattern.slice(1)
  return `private const ROUTES: List<List<Part>> = [${matched.map((p) => p.parts).join(', ')}]
private const NAMES: List<List<Text>> = [${matched.map((p) => listText(p.names)).join(', ')}]
private const PATTERNS: List<Text> = ${listText(places.map(({ pattern }) => pattern))}
/// Their folders, by which the log names them.
private const FOLDERS: List<Text> = ${listText(places.map(folderOf))}
/// Where the addresses without parameters lead, as \`matchPath\` says: they are looked up as they are sent.
private const PLACES: Map<Text, Int> = placesOf(ROUTES, ${listText(sorted.filter(isPlainPath))})`
}

/** The function that answers a request for a route of the program. */
function routedCode(
  parts: MainParts,
  {
    uses,
    seen,
    site,
    handled,
    searched,
    acts,
    says,
    shared,
    keyed,
  }: {
    uses: string
    /** What the program has counted for the request, for the server behind it. */
    seen: string
    /** Something asks where the request was sent. */
    site: boolean
    /** `handle` of the app is around all routes. */
    handled: boolean
    /** Some route refuses a query that does not fit its `search`. */
    searched: boolean
    /** Some page has an action. */
    acts: boolean
    /** The code writes to the log. */
    says: boolean
    /** Some address has a page and an endpoint. `hooked`: the hooks see what `Accept` has decided. */
    shared: false | 'plain' | 'hooked'
    /** Some route has `idempotent`. */
    keyed: boolean
  },
): string {
  const { limits, i18n, notes, paged } = parts
  /** What the route answers is in the language of the request, unless `handle` around it has seen to that. */
  const spoken = (answer: string): string => (i18n && !handled ? inLanguage(answer) : answer)
  const sent = (answer: string): string => {
    const own = `own(route, request, ${answer})`
    return limits ? `limited(${own}, counts)` : own
  }
  const varies = (answer: string): string => `negotiated(route, request.method, ${answer})`
  const failed = (answer: string): string => (shared ? varies(answer) : answer)
  /** Sends what the route came to. */
  const ends = (made: string, whole: (answer: string) => string): string =>
    answering(
      parts.session !== undefined,
      'route',
      // With sessions `remembered` has told the router.
      parts.session ? made : `toRouter(asked, ${made}, false)`,
      seen,
      (answer) => `${says ? 'tellsLines() ' : ''}return ${sent(whole(answer))}`,
    )
  const outcome = says ? 'if isOutcome(thrownWith(reason).reason) { tellsLines() } ' : ''
  return `/// The answer of this program to a request for one of its routes.
private fn routed(${shared ? 'place' : 'route'}: Int, ${parts.session || site ? 'came' : 'asked'}: Asked, request: Request) -> Response uses ${uses} {
${notes ? `    takesRoute(${shared ? 'place' : 'route'})\n` : ''}${shared ? '    let route = halfOf(place, request.method)\n' : ''}${searched ? `    if ${REFUSED_SEARCH}(route) { return inTurn(request, "") }\n` : ''}${limits ? '    let counts = countedFor(route, request.method)\n    if counts.over || mayBeCross(request) { return inTurn(request, counts.seen) }\n' : ''}    if !isMine(route, request.method) || ${keyed ? 'isRepeated(route, request.method) || ' : ''}!mayAsk(route, request.method) || request.body.len > mostOf(route, request.method) || isOtherForm(route, request) { return inTurn(request, ${seen}) }
${parts.session || site ? '    var asked = came\n' : ''}${firstCode(site, parts.session, seen)}${paged ? `    // A browser gets a page for an error of an endpoint, which the JavaScript draws. One that changes something runs once.\n    if isOnce(route, request.method) && !isPage(route) && requestHeader("accept").contains("text/html") { return inTurn(request, ${seen}) }\n` : ''}    var slow = TARGET > 0 && isSlow(route)
    if slow { match mayCalculate(route, PATIENCE, MOST) { Some(calculates) { slow = calculates } None { return full() } } }
    if !slow && !hasTurn(false) { return full() }
    let begun = if TARGET > 0 { monotonicNanos() } else { 0 }
    let since = if TARGET > 0 { awakeBefore(route) } else { emptyList<Int>() }
    beginsOnce()
${says ? '    beginsLines()\n' : ''}    let made = called(route, asked, request)
    if TARGET > 0 { hasTaken(route, slow, begun, since) }
    match made {
        Ok(one) { match one { Some(response) { ${ends('response', (of) => spoken(shared === 'plain' ? varies(of) : of))} } None { return inTurn(request, ${seen}) } } }
        Err(reason) { match failed(route, reason) { Some(answer) { ${ends('answer', (of) => (i18n ? inLanguage(failed(of)) : failed(of)))} } None { ${acts ? outcome : ''}return ${acts ? `drawnFor(request, ${seen}, reason)` : `beside(request, ${seen})`} } } }
    }
}`
}

/** Whether a page says its own address, or a language is that of the host. */
const saysSite = ({ i18n, paged, slashes }: MainParts): boolean =>
  i18n?.routing === 'domain' || (paged && (i18n ? !i18n.site : slashes === 'ignore'))

/** Whether some page has what starts in the browser, and the scripts that the program knows of. */
function scriptsIn(
  { routes, islands: known }: MainParts,
  endpoints: ServerText['endpoints'],
): { live: boolean; scripts: string | false | undefined } {
  const elements = routes.some(({ page }) => page?.frame.elements.length)
  const loads = elements || endpoints.some(({ islands }) => islands === 'load')
  return {
    live: elements || endpoints.some(({ islands }) => islands),
    scripts: loads && known?.scripts,
  }
}

/** The checks of what the operations take and give, and the quick ones of bodies among them. */
function checksIn(operations: Json) {
  const nodes = new Map<string, CheckNode>()
  const write = (name: string, node: CheckNode): string => {
    nodes.set(name, node)
    return duorynCheck(name, node)
  }
  const { emitted, roots } = checksOf(operations, write, hasNoCheck)
  return { emitted, operations, roots, sure: new SureChecks(nodes) }
}

/** What the program reads once, when it starts: its settings, keys and files, and the constants that the JavaScript gave. */
function startCode(
  parts: ServerParts,
  kept: boolean,
  given: Parameters<typeof givenCode>[0],
): string {
  return `${parts.begins ? `private const BEGINS: Text uses env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_BEGUN}"\n` : ''}private const ALL_BEHIND: Bool uses env = environment("${DUORYN_ALL_BEHIND}").getOr("") != ""
${parts.session ? sessionCode(parts.session) : ''}${parts.profiled ? `/// The token of \`profile()\`.\nprivate const ${TIMED}: Text uses env = environment(${text(PROFILE_TOKEN_ENV)}).getOr("")\n` : ''}${givenCode(given)}${kept ? `${shelfCode}\n` : ''}${parts.files ? `private const FILES: FileTable uses clock, env, files = fileTable(environment("${DUORYN_FILES}").getOr(""), environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_FILE_TABLE}", environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_COPIES}", ${DUORYN_FILE_KEPT}, parseInt(environment("${DUORYN_FILES_KEPT_ENV}").getOr("")).getOr(0), ${parts.made ? '!ALL_BEHIND' : 'false'})\n` : ''}`
}

/** The generated main of the server. */
export function serverMain(
  { code, modules, endpoints, hooks, given }: Omit<ServerText, 'losses' | 'stays'>,
  parts: MainParts,
): string {
  const { patterns, routes, operations, duo, bodyLimit, workers, files, behind } = parts
  const { limits, i18n, notes, trust, errors } = parts
  /** What the program has counted for the request, for the server behind it. */
  const seen = limits ? 'counts.seen' : '""'
  /** The routes whose copies it gives out. */
  const kept = routes.filter(({ kept, file }) => kept && endpoints.some((e) => e.file === file))
  const asks = new RegExp(`\\bcallOut(?:All)?\\(${CALLS}, `).test(code)
  const wants = asksFor(code)
  const site = kept.length > 0 || wants.site || saysSite(parts)
  const uses = effectsOf(duo.needs, asks || wants.id || drawsRandom(parts, code))
  const lasts = lastingIn(code)
  const images = hasImages(code)
  const { live, scripts } = scriptsIn(parts, endpoints)
  const { emitted, ...checks } = checksIn(operations)
  const sorted = [...patterns].sort(byPrecedence)
  const shared = parts.shared ?? new Map<string, Shared>()
  const places = placesIn(sorted, routes, shared)
  const around = hooksByRoute(places, endpoints)
  const searches = places.map(({ route }) => searchOf(operations, route))
  const searched = parts.refusesSearch ? searchRefused(searches, checks.roots) : undefined
  const runs = { uses, hooks: hooks.locals }
  const { own, runners } = runnersOf(
    places,
    endpoints,
    {
      ...parts,
      ...runs,
      lasts,
      images,
      kept: {
        ...runs,
        language: i18n && `${LANGUAGES}.codes[asked.lang]`,
        counts: notes?.counts === true,
      },
    },
    checks,
  )
  const drawn = { places, own, ...runs }
  const acts = own.some((all) => all.some(({ action }) => action))
  const says = /\bsays\(/.test(code)
  const trusts = !!(limits || notes || trust?.trustProxy) || code.includes('visitor(TRUST)')
  return `// Generated by fyrqo. Do not edit.
use http
use web
use server
use pass
use lanes
use files
use gate
${usedBy(parts, { modules, matches: [...emitted, ...checks.sure.code].some((one) => one.includes('matches(pattern(')), calls: asks || wants.body || duo.code.some((one) => one.includes('boundError(')), live, images, kept: kept.length > 0, says, trusts })}

${parts.preferences ? `${preferencesCode(parts.preferences)}\n\n` : ''}${asks ? `${callsCode(parts.calls)}\n\n` : ''}${scripts ? `${scripts}\n\n` : ''}${code.replaceAll(ENDPOINT_NEEDS, uses)}
${
  i18n
    ? `${languageCode(i18n, shared.size > 0).replaceAll(ENDPOINT_NEEDS, uses)}
`
    : ''
}${[...duo.code, ...emitted, ...checks.sure.code, ...runners].join('\n\n')}

${placesCode(sorted, places)}
${startCode(parts, kept.length > 0, given)}
${REFUSED}

/// Whether an endpoint in this program answers. The JavaScript has the others.
${whetherOf('isMine', own, () => true)}
${whetherOf('takesForm', own, ({ forms }) => forms)}
${whether('isPage', own, ({ page }) => page)}
${whether('isAlone', own, ({ alone }) => alone)}
${parts.paged || lastOf(hooks, around).some((hook) => hook.throws) || [...around.values()].some((one) => one.after.length) ? `/// Whether it does something that must not be done twice.\n${whetherOf('isOnce', own, ({ acts }) => acts)}\n` : ''}
${calledCode({
  hooks,
  routes: around,
  calls: callsOf(own, hooks.locals),
  asks: wants,
  spoken: i18n !== undefined,
  noted: notes,
  ids: places.map(({ pattern }) => pattern),
  shared: shared.size > 0,
  uses,
  limit: (all) => (parts.timeout > 0 && all.some(lasts) ? `timeLimit(${parts.timeout})` : ''),
})}

${trusts ? trustCode(trust ?? {}) : ''}${siteCode(trust)}${
  limits
    ? limitsCode(
        limits,
        places.map(({ pattern }) => pattern),
      ) + LIMITED
    : ''
}${rulesCode(places.map(({ route }) => route?.rules))}

${parts.versions ? `${versionsCode(parts.versions, sorted)}\n` : ''}${searched ? `${searched}\n\n` : ''}${helpers(parts, uses)}

${routedCode(parts, { uses, seen, site, handled: hooks.handle !== undefined, searched: searched !== undefined, acts, says, shared: shared.size > 0 && (hooks.locals ? 'hooked' : 'plain'), keyed: places.some(({ route }) => route?.keyed) })}

${errors ? `${errorsCode(errors, drawn)}\n${nowhereCode(errors, `${wants.id ? `    asked.id = ${idCode(notes)}\n` : ''}${firstCode(site, parts.session, '""')}`, drawn, i18n !== undefined, parts.session !== undefined)}\n` : ''}${halvesCode(sorted, shared)}${keyedCode(places)}${acts ? `${DRAWN.replace(ENDPOINT_NEEDS, uses)}\n\n` : ''}/// Whether a page of another site may have sent it. Only the JavaScript may look at that.
private fn mayBeCross(request: Request) -> Bool uses net { return isForm(request.method) && mayCross() }

/// Whether it brings a form, or what may be one, to an endpoint that reads none itself.
private fn isOtherForm(route: Int, request: Request) -> Bool uses net { return request.body.len > 0 && isForm(request.method) && !takesForm(route, request.method) }

${notes ? `${notesCode(notes, uses)}\n\nprivate fn unnoted` : 'fn answer'}(request: Request) -> Response uses ${uses} {
    if bodyTooLarge() { return failure(413, title(413), "Request body is larger than ${bodyLimit} bytes").response }
    let target = requestTarget()
    let sent = target.slice(0, target.indexOf("?"))
${parts.profiled ? `    if ${TIMED} != "" && sameSecret(requestHeader("authorization").asBytes(), ("Bearer " + ${TIMED}).asBytes()) { return inTurn(request, "") }\n` : ''}${notes?.counts ? '    if COUNTED.tryGet(2).getOr("") == sent { tellCounts(COUNTS_FILE, BOUNDS, PATTERNS, 1) }\n' : ''}    // Health checks and their like never wait, and only the server beside knows their answers.
    if OPEN.contains(sent) { return beside(request, "") }
${files ? filesCode(parts.packs, i18n, parts.slashes) : ''}${parts.begins ? '    if !hasBegun(BEGINS) { return beside(request, "") }\n' : ''}    // Another form of an address, and a form that a page has sent, are the app's to look at.
    if ALL_BEHIND${limits ? '' : ' || mayBeCross(request)'} { return inTurn(request, "") }
${routeCode(parts)}}

${start(workers, bodyLimit, behind, uses, sharedIn(parts, trusts, given, scripts, kept.length > 0), parts, kept.length ? shelvesCode(kept.map(({ pattern }) => pattern)) : '')}
`
}

/** A part of the server that is no generated code. */
const part = (name: string): string =>
  readFileSync(join(import.meta.dir, '../compiler/duoryn/server', name), 'utf8')

/** Why the input or the answers of an endpoint can't be checked in Duoryn, by its operation: `POST /users`. */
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
    if (reason) why.set(name, reason)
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
    pages.push({
      page: file,
      layouts: page.parts.flatMap((part) => (part.file === file ? [] : [part.file])),
    })
  }
  const urls = (file: string): string | undefined =>
    islands?.urls[relative(root, file).replaceAll('\\', '/')]
  return { files: new Map(files), routes: pages, urls }
}

/** What the program answers itself and what stays with the server behind it, before there is a program. */
export type DuoReading = Omit<DuoServer, 'file'>

type ServerParts = Omit<MainParts, 'duo'>
type ServerConfig = Parameters<typeof nativesOf>[0]

const duoFiles = (config: DuoConfig, names: readonly string[]): Promise<DuoOutput[]> =>
  Promise.all(names.map((name) => compileDuo(config, duoFile(config, name))))

/** What the build of a server would say of the app, without the program. */
export async function checkDuoServer(
  config: ServerConfig,
  parts: ServerParts,
  log: (message: string) => void,
): Promise<DuoReading> {
  const { says } = await readDuoServer(config.root, parts, nativesOf(config, log), async (names) =>
    callables(await duoFiles(config, names)),
  )
  return says
}

/** Reads the endpoints and pages of `routes`, and compiles those that have a form in Duoryn. `called`: gives the functions of `.duo` files. */
async function readDuoServer(
  root: string,
  { routes, ...parts }: ServerParts,
  natives: NativeSource,
  called: (names: readonly string[]) => Promise<readonly DuoCallable[]>,
): Promise<{ compiled: ServerText; tried: readonly ServedRoute[]; says: DuoReading }> {
  const without = unchecked(parts.operations)
  // What comes in and goes out is the JavaScript's to check where that makes the answers.
  const tried = routes.filter((route) => route.kept || !uncheckedOf(without, route))
  const pages = pagesIn(root, tried, parts.islands)
  const sources = new Map(
    tried.flatMap(({ file, page, kept, failure }) =>
      page || failure ? [] : [[file, kept ? KEPT_CODE : readFileSync(file, 'utf8')] as const],
    ),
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
        audits: parts.audits === true && !parts.notes?.traces,
        slashed: parts.slashes === 'always',
        gives: parts.gives,
        // Rust draws the pages of its app itself.
        actions: parts.gives,
        session: parts.session !== undefined,
        env: parts.env,
        lang: parts.lang,
        speech: parts.speech,
        preferences: parts.preferences?.declared?.map(({ name }) => name),
        images: parts.images,
        natives,
        schemas: (file, method) => {
          const route = tried.find((one) => one.file === file)
          const schemas =
            method === SEARCH_OF
              ? searchOf(parts.operations, route)
              : route && parts.operations[`${method} ${route.pattern}`]
          return isRecord(schemas) ? schemas : undefined
        },
        hooks: parts.hooks && read(parts.hooks),
        asked: new Map(
          tried.flatMap(({ file, asked }) => (asked ? [[file, asked.map(read)] as const] : [])),
        ),
      })
    : NO_SERVER
  const waits = waitingIn(compiled.code)
  /** Why the rules of a page leave its forms to the JavaScript. */
  const closedTo = (of: string) => tried.find(({ file }) => file === of)?.action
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
  const endpoints = compiled.endpoints.filter(
    ({ file, action, after }) => !timed.has(file) && !((action || after) && closedTo(file)),
  )
  const says = readingOf(
    root,
    { ...compiled, endpoints },
    { routes, tried, without, timed, closedTo },
  )
  return { compiled: { ...compiled, endpoints }, tried, says }
}

/** The files of the program beside its main. */
const PARTS = [
  ...[
    'server',
    'pass',
    'lanes',
    'files',
    'gate',
    'calls',
    'islands',
    'images',
    'limits',
    'logs',
    'counts',
  ],
  ...['traces', 'locale', 'session', 'tags', 'packed', 'versions', 'shelf', 'lines'],
]

/** Compiles the server: the endpoints and pages that have a form in Duoryn, and the way to the JavaScript for the rest. */
export async function buildDuoServer(
  config: ServerConfig,
  parts: ServerParts,
  log: (message: string) => void,
  system: System | undefined,
): Promise<DuoServer> {
  let files: readonly DuoOutput[] = []
  let bound: readonly NativeFile[] = []
  const natives = nativesOf(config, log, (found) => {
    bound = found
  })
  const { compiled, tried, says } = await readDuoServer(
    config.root,
    parts,
    natives,
    async (names) => {
      files = await duoFiles(config, names)
      return callables(files)
    },
  )
  const app = files.map((output) => ({ file: duoFile(config, output.name), output }))
  const { duo, settings, sources } = duoModules(app, bound)
  const main = serverMain(compiled, { ...parts, routes: tried, duo })
  const file = await compileDuoProgram(
    config,
    'server',
    (from) => ({
      'main.duo': main,
      ...Object.fromEntries(PARTS.map((name) => [`${name}.duo`, part(`${name}.duo`)])),
      'duoryn.toml': settings(from),
    }),
    'main.duo',
    sources,
    system,
  )
  return { file, ...says }
}
