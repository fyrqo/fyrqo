import { ANSWER, HALF, PLAIN, text } from '#compiler/duoryn'
import {
  CACHE_GUARDED,
  CACHE_PAGE,
  CAPACITY_RETRY_AFTER,
  CLEAR_PAGES_AHEAD,
  REQUEST_ID_HEADER,
  SERVER_HOST,
  SERVER_PORT,
  SERVER_QUEUE_TIME,
} from '#config/defaults'
import {
  DUORYN_BEHIND,
  DUORYN_BEHIND_COUNT,
  DUORYN_GATE,
  DUORYN_GATE_INTERVAL,
  DUORYN_KEPT,
  DUORYN_LANE_AGAIN,
  DUORYN_LANE_READERS,
  DUORYN_LISTENS,
  DUORYN_PATIENCE,
  DUORYN_SERVER_SECONDS,
  DUORYN_WAITING_ENV,
  DUORYN_WAITING_LEAST,
  DUORYN_WORKERS_ENV,
  DUORYN_WORKERS_LEAST,
} from '#config/defaults-duoryn'
import { notesStart } from './duo-notes.ts'
import type { MainParts } from './duo-server.ts'
import { packedCode } from './duo-serving.ts'

/** The server behind the program: its name in the log, and what starts the two. */
export interface Behind {
  readonly name: string
  readonly start: string
  /** It takes requests that no process waits for (`lanes.duo`). */
  readonly lanes: boolean
}

/** An answer with its tag, and with the headers of its route. */
function crossed({ tags, versions }: MainParts): string {
  // Another header may give another answer: so says an endpoint, whatever it is.
  const says = versions && `varied(made, ${text(versions.rule.header)})`
  const said = says ? `if isPage(route) { made } else { ${says} }` : 'made'
  return `crossed(route, request.method, ${tags ? `tagged(request, ${said})` : said})`
}

/** Gives a request to the JavaScript without waiting for it, where the two can speak that way. */
const handedOver = (
  limit: number,
  notes: MainParts['notes'],
): string => `    if isPlainCall(request) {
        match handedOn(asked(request, counted, acted), BEHIND, ${Math.ceil(limit / 1000)}, wait) {
            Some(later) {${notes?.counts ? ' if COUNTED[0] != "" { countRunning(-1) }' : ''}${notes ? ' answeredElsewhere()' : ''} return later }
            None { }
        }
    }
`

/** The processes that read what the JavaScript answers. */
const readers = `    openLanes()
    let gone = failure(502, title(502), title(502)).response
${Array.from({ length: DUORYN_LANE_READERS }, (_, i) => `    runEvery(${DUORYN_LANE_AGAIN}, () => readAnswers(BEHIND, ${i}, gone))\n`).join('')}`

/** How the server lets the JavaScript answer, and what it makes of an answer or an error of its own. */
export function helpers(parts: MainParts, uses: string): string {
  const { timeout, waiting, paged, ahead, behind, told, packs, notes } = parts
  const limit = timeout > 0 ? timeout + DUORYN_PATIENCE : DUORYN_SERVER_SECONDS * 1000
  const reports = notes?.lines ? uses : 'console, net, workspace'
  const report = notes?.lines
    ? `loggedError(LOG[0], FOLDERS[route], PATTERNS[route], reason.slice(1), 500, ${text(REQUEST_ID_HEADER)})`
    : 'eprint("[fyrqo] route " + FOLDERS[route] + ": Error: " + oneLine(reason.slice(1)))'
  return `/// The sockets of what answers behind this program.
private const BEHIND: List<Text> uses env = socketsIn(environment("${DUORYN_BEHIND}").getOr(""), parseInt(environment("${DUORYN_BEHIND_COUNT}").getOr("1")).getOr(1))

/// The requests that may wait for them, and the places beside: for those that wait or compute for long in this program.
private const WAITING: Int uses env = ${waiting ?? `parseInt(environment("${DUORYN_WAITING_ENV}").getOr("")).getOr(${DUORYN_WAITING_LEAST})`}
private const BESIDE: Int uses env = (WAITING + ${DUORYN_KEPT - 1}) / ${DUORYN_KEPT}

/// Whether another WebSocket fits. It waits in no process, but takes two connections, and some stay free for requests.
/// This looks at every open connection, so only who opens one asks.
private fn roomForSocket() -> Bool uses net {
    let now = serverState()
    return 2 * now.joined + now.webSockets + 2 <= now.socketPlaces
}

/// What the server that started this program says of \`server.reserve\` and the options beside it, then the paths that are
/// always answered. Without a reserve there is nothing.
private const GATE: List<Text> uses env = environment("${DUORYN_GATE}").getOr("").split("\\n")
/// How full the machine may be, in thousandths. 0: there is no gate.
private const TARGET: Int uses env = parseInt(GATE[0]).getOr(0)
private const PATIENCE: Int uses env = parseInt(GATE.tryGet(1).getOr("")).getOr(${SERVER_QUEUE_TIME})
private const QUEUE: Int uses env = parseInt(GATE.tryGet(2).getOr("")).getOr(0)
private const MOST: Int uses env = if QUEUE > 0 { min(QUEUE, WAITING) } else { WAITING }
private const RETRY_AFTER: Text uses env = GATE.tryGet(3).getOr("${CAPACITY_RETRY_AFTER}")
private const OPEN: List<Text> uses env = if GATE.len > 4 { GATE.slice(4) } else { emptyList<Text>() }

/// One look at the machine: \`gate.duo\` lets as many requests start as there is room for.
private fn watch() uses clock, console, env, files, workspace { look(TARGET) }

private fn full() -> Response uses env, net {
    responseHeader("retry-after", RETRY_AFTER)
    return refused(503, title(503))
}

/// Lets the JavaScript answer. A request that waits for it holds no worker, but a place. Those that \`waitLimit\` adds stay
/// free: past the last one no request is answered at all, one for this program neither.
private fn beside(request: Request, counted: Text) -> Response uses ${uses} { return passedBeside(request, counted, false, 0) }

/// The same. With acted, the body is what the action of the page came to. \`wait\`: the milliseconds until its turn.
private fn passedBeside(request: Request, counted: Text, acted: Bool, wait: Int) -> Response uses ${uses} {
    // What may stay open for hours leaves some places to the requests that end.
    let most = if requestHeader("accept").contains("text/event-stream") { max(1, WAITING - BESIDE) } else { WAITING }
    if waitingRequests()${behind.lanes ? ' + runningCalls()' : ''} >= most || (wantsSocket() && !roomForSocket()) { return full() }
${behind.lanes ? handedOver(limit, notes) : ''}    if wait > 0 { sleepMillis(wait) }
${notes?.counts ? '    if COUNTED[0] != "" { countRunning(-1) }\n' : ''}    match passed(request, counted, acted, BEHIND, ${limit}) {
        Ok(response) {${notes ? ' answeredElsewhere()' : ''} return response }
        Err(reason) {
${notes?.counts ? '            if COUNTED[0] != "" { countRunning(1) }\n' : ''}            if isFull(reason) { return full() }
            if !hasLeft(reason) { eprint("[fyrqo] " + request.method + " " + request.path + ": no answer of ${behind.name}: " + reason) }
            return refused(502, title(502))
        }
    }
}

/// What an endpoint threw, as an answer. The text of other errors is for the log alone.
private fn thrown(route: Int, text: Text) -> Answer uses ${reports} {
    let error = thrownWith(text)
    let reason = error.reason
    if reason.startsWith(${text(ANSWER)}) {
        let end = reason.indexOf(" ")
        let status = parseInt(reason.slice(1, end)).getOr(500)
        return ${paged ? 'variedOnAccept(' : '('}madeFor(failure(status, title(status), reason.slice(end + 1)), error.given))
    }
    ${report}
    return ${paged ? 'variedOnAccept(' : '('}madeFor(failure(500, title(500), "Something went wrong"), error.given))
}

/// The answer of this program for what a route threw, or none where the JavaScript makes it.
private fn failed(route: Int, reason: Text) -> Option<Answer> uses ${reports} {
    // The page of an error is made by the JavaScript, which knows all of the app's.
    if isPage(route) { return if isAlone(route) { ledAway(reason) } else { None<Answer>() } }
    match ledAway(reason) { Some(answer) { return Some(answer) } None { } }
${paged ? '    if !hasDone() && requestHeader("accept").contains("text/html") { return None<Answer>() }\n' : ''}    let why = thrownWith(reason).reason
    if why == ${text(HALF)} && hasDone() { return Some(thrown(route, ${text(`${PLAIN}Duoryn has no form for what this came to after a change, and the JavaScript would do that a second time.`)})) }
    // A cut may go through a character, and only the JavaScript has halves of one.
    return if why == ${text(HALF)}${told ? ` || !why.startsWith(${text(ANSWER)})` : ''} { None<Answer>() } else { Some(thrown(route, reason)) }
}

/// Whether a request has had its turn. False: the machine is full and too many wait.
private fn hasTurn(slow: Bool) -> Bool uses clock, env, workspace { return TARGET == 0 || mayStart(PATIENCE, MOST, slow) }

/// Lets the JavaScript answer once the request has had its turn.
private fn inTurn(request: Request, counted: Text) -> Response uses ${uses} {
    let wait = if TARGET == 0 { 0 } else { startsIn(PATIENCE, MOST, true, ${behind.lanes ? 'isPlainCall(request)' : 'false'}) }
    return if wait < 0 { full() } else { passedBeside(request, counted, false, wait) }
}

/// An answer of this program with its headers, and what the app's config adds to each or takes away.
private fn own(route: Int, request: Request, made: Answer) -> Response uses net, console, env {
    let answer = ${packs ? packedCode(packs, crossed(parts)) : crossed(parts)}
    var response = answer.response
    let mine = answer.own && ["GET", "HEAD"].contains(request.method)
    for i in 0..answer.names.len {
        if isTaken(route, request.method, answer.names[i]) { continue }
        var value = answer.values[i]
        if mine && answer.names[i] == "cache-control" && tryText(value).getOr("") == ${text(CACHE_PAGE)} { value = ${text(CACHE_GUARDED)}.asBytes() }
        match tryResponseHeader(answer.names[i], value) {
            Ok(_done) { }
            Err(reason) {
                eprint("[fyrqo] header " + answer.names[i] + ": " + reason)
                response = failure(500, title(500), "Something went wrong").response
            }
        }
    }
    let rule = if answer.names.contains("cache-control") { "" } else { keptByRule(route, request.method) }
    if rule != "" { responseHeader("cache-control", rule) } else if mine && !answer.names.contains("cache-control") && !answer.names.contains("location") { responseHeader("cache-control", "private") }
    configured(route, request.method, answer.names, answer.alone)
${ahead ? `    if !["GET", "HEAD"].contains(request.method) && response.status < 400 { responseHeader("clear-site-data", ${text(CLEAR_PAGES_AHEAD)}) }\n` : ''}    return response
}`
}

/** Says the limits of a request on an answer. */
export const LIMITED = `private fn limited(response: Response, counts: Counted) -> Response uses net {
    if counts.seen != "" {
        responseHeader("ratelimit-policy", counts.policy)
        responseHeader("ratelimit", counts.left)
    }
    return response
}

`

/** What the program does before its first request. */
export const start = (
  workers: number | undefined,
  bodyLimit: number,
  behind: Behind,
  uses: string,
  /** Constants that the workers share, as each makes those of its own that are not there when it starts. */
  shared: readonly string[],
  { begins, limits, notes }: Pick<MainParts, 'begins' | 'limits' | 'notes'>,
  /** More that it does. */
  more = '',
): string => `fn main() uses ${uses} {
    assert(environment("${DUORYN_BEHIND}").getOr("") != "", "Start this server with \`${behind.start}\` in the folder of the build: it starts ${behind.name} beside it.")
    let port = parseInt(environment("PORT").getOr("${SERVER_PORT}"))?
    let host = environment("HOST").getOr("${SERVER_HOST}")
    bodyLimit(${bodyLimit}, true)
    let at = listenOn(host, port)?
    print("${DUORYN_LISTENS}" + intText(at))
    // Each worker may be past the look at the limit with a request that does not wait yet.
    let workers = ${workers ?? `parseInt(environment("${DUORYN_WORKERS_ENV}").getOr("${DUORYN_WORKERS_LEAST}"))?`}
    waitLimit(WAITING + BESIDE + 2 * workers)
${limits ? '    openLimits()\n' : ''}${notes?.counts ? notesStart : ''}${begins ? '    openGate()\n    if TARGET > 0 {\n' : '    if TARGET > 0 {\n        openGate()\n'}        runEvery(max(1, parseInt(environment("${DUORYN_GATE_INTERVAL}").getOr(""))?), watch)
    }
${behind.lanes ? readers : ''}${more}${shared.map((name) => `    let _ = ${name}\n`).join('')}    serveHttp(answer, workers, ${DUORYN_SERVER_SECONDS})
}`
