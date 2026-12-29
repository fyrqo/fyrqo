/**
 * A server in Duoryn (RFC 0046, step 8): the endpoints compiled from TypeScript, the checks of their schemas, the app's
 * `.duo` functions, and a generated main with the routes. What it does not answer itself goes to the app's JavaScript on a
 * local socket.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  ANSWER,
  CALLS,
  type DuoCallable,
  duorynServer,
  ENDPOINT_NEEDS,
  type Endpoint,
  FLAG,
  HALF,
  lastingIn,
  listOf,
  NO_SERVER,
  NUMBER,
  type PageFile,
  type Pages,
  PLAIN,
  type ServerText,
  TEXT,
  type Type,
  text,
} from '#compiler/duoryn'
import {
  CACHE_GUARDED,
  CACHE_PAGE,
  CAPACITY_RETRY_AFTER,
  CLEAR_PAGES_AHEAD,
  FETCH_REDIRECTS,
  FETCH_RESPONSE_BYTES,
  FETCH_TIMEOUT,
  FETCH_USER_AGENT,
  SERVER_HOST,
  SERVER_PORT,
  SERVER_QUEUE_TIME,
} from '#config/defaults'
import {
  DUORYN_ALL_BEHIND,
  DUORYN_BEGUN,
  DUORYN_BEHIND,
  DUORYN_BEHIND_COUNT,
  DUORYN_FILE_KEPT,
  DUORYN_FILE_TABLE,
  DUORYN_FILES,
  DUORYN_FILES_KEPT_ENV,
  DUORYN_GATE,
  DUORYN_GATE_INTERVAL,
  DUORYN_KEPT,
  DUORYN_LISTENS,
  DUORYN_PATIENCE,
  DUORYN_SERVER_SECONDS,
  DUORYN_SHORT_BODY,
  DUORYN_WAITING_ENV,
  DUORYN_WAITING_LEAST,
  DUORYN_WORKERS_ENV,
  DUORYN_WORKERS_LEAST,
} from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import { STATUS_TITLES, statusTitle } from '#config/http'
import { checkedByLibrary, fields, mayList, onlyList, portableError } from '#openapi/portable'
import { byPrecedence } from '#router/match'
import type { FetchOptions } from '#spec'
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
  givenTo,
  hasHooks,
  STATE,
  takenBy,
} from './duo-hooks.ts'
import { ISLAND_SCRIPTS, pageCode } from './duo-pages.ts'
import type { ServedIslands, ServedRoute, SetHeaders } from './duo-routes.ts'
import { duoFile } from './duo-types.ts'
import { checksOf } from './validator-code.ts'
import { duorynCheck } from './validator-duoryn.ts'
import { SureChecks } from './validator-duoryn-sure.ts'
import type { CheckNode } from './validator-nodes.ts'

type Json = Record<string, unknown>

/** What `.duo` types are to JavaScript, in the trial: whole numbers, numbers, texts, flags and lists of them. */
function typeOf(duo: string): Type | undefined {
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  if (item) {
    const of = typeOf(item)
    return of && listOf(of)
  }
  if (duo === 'Int' || duo === 'Float') return NUMBER
  return duo === 'Text' ? TEXT : duo === 'Bool' ? FLAG : undefined
}

/** `value` of JavaScript's type as the `.duo` type, which may fail. */
function into(value: string, duo: string, name: string): string {
  if (duo === 'Int') return `wholeNumber(${value}, ${text(name)})?`
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  return item && /\bInt\b/.test(item) ? `${value}.map(i => ${into('i', item, name)})` : value
}

/** The other way. */
function out(value: string, duo: string): string {
  if (duo === 'Int') return `toFloat(${value})`
  const item = /^List<(.+)>$/.exec(duo)?.[1]
  return item && /\bInt\b/.test(item) ? `${value}.map(i => ${out('i', item)})` : value
}

/** The functions of `.duo` files that endpoints can call, and the code of what calls them. */
function callables(files: readonly DuoOutput[]): { all: DuoCallable[]; code: string[] } {
  const all: DuoCallable[] = []
  const code: string[] = []
  for (const [m, file] of files.entries())
    for (const fn of file.functions) {
      const result = /^Result<(.+)>$/.exec(fn.result)?.[1] ?? fn.result
      const [params, gives] = [fn.takes.map(typeOf), typeOf(result)]
      const known = params.flatMap((type) => type ?? [])
      if (!gives || known.length < params.length) continue
      const name = `d${m}_${fn.name}`
      const given = fn.takes.map((duo, i) => into(`a${i}`, duo, fn.parameters[i] ?? '')).join(', ')
      const types = known.map((type, i) => `a${i}: ${jsType(type)}`).join(', ')
      const uses = fn.needs.length ? ` uses ${fn.needs.join(', ')}` : ''
      const call = `m${m}.${fn.name}(${given})`
      const body =
        fn.gives === 'result'
          ? `match ${call} { Ok(value) { return Ok(${out('value', result)}) } Err(reason) { return Err(${text(PLAIN)} + reason) } }`
          : `return Ok(${out(call, result)})`
      code.push(`private fn ${name}(${types}) -> Result<${jsType(gives)}>${uses} { ${body} }`)
      const effects = fn.needs.length > 0
      all.push({ name, params: known, gives, effects, from: `duo:${file.name}`, exported: fn.name })
    }
  return { all, code }
}

const jsType = (type: Type): string =>
  type.is === 'list'
    ? `List<${jsType(type.of)}>`
    : type.is === 'number'
      ? 'Float'
      : type.is === 'flag'
        ? 'Bool'
        : 'Text'

/** A route's pattern as the parts that `server.duo` matches, and the names of its parameters. */
export function partsOf(pattern: string): { parts: string; names: string[] } {
  const names: string[] = []
  const parts = pattern
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const [, maybe, rest, one] =
        /^(?:\[\[(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\])$/.exec(segment) ?? []
      const name = maybe ?? rest ?? one
      if (name) names.push(name)
      return maybe
        ? 'Part.Maybe'
        : rest
          ? 'Part.Rest'
          : one
            ? 'Part.One'
            : `Part.Fixed(${text(segment)})`
    })
  return { parts: parts.length ? `[${parts.join(', ')}]` : 'emptyList<Part>()', names }
}

/** Whether a pattern is the one address that it stands for, which no URL parser changes. */
const isPlainPath = (pattern: string): boolean => /^(?:\/[\w~-][\w.~-]*)+$/.test(pattern)

const listText = (all: readonly string[]): string =>
  all.length ? `[${all.map(text).join(', ')}]` : 'emptyList<Text>()'

/** The call that makes `searchParams` what the schema of a query checks. */
export function queryCall(schema: Json): string {
  const plan = fields(schema)
  const listing = (name: string, key: string): string =>
    `Listing { name: ${text(name)}, may: ${mayList(plan, key)}, only: ${onlyList(plan, key)} }`
  const named = [...new Set([...plan.props.keys(), ...plan.required])]
  const list = named.length
    ? `[${named.map((n) => listing(n, n)).join(', ')}]`
    : 'emptyList<Listing>()'
  const rest = plan.extra || plan.strict ? `Some(${listing('', '\0')})` : 'None<Listing>()'
  return `queryFields(requestQuery(), ${list}, ${rest})`
}

/**
 * The function that checks the input of an endpoint and calls it. `schemas`: of `operations.json`. `lasts`: whether the
 * endpoint can take long. A timer costs about as much as a third of a short request, so a short body of a simple schema
 * has none. Other schemas, such as those with a choice between several, keep it.
 */
function runner(
  name: string,
  { name: fn, inputs }: Endpoint,
  schemas: Json,
  roots: ReadonlyMap<string, string>,
  sure: SureChecks,
  uses: string,
  { timeout, lasts, hooks }: { timeout: number; lasts: boolean; hooks: boolean },
): string {
  const lines: string[] = []
  const of = (part: string): { schema: Json; check: string } | undefined => {
    const schema = schemas[part]
    if (!isRecord(schema)) return undefined
    const check = roots.get(JSON.stringify(schema))
    if (check) return { schema, check }
    throw new Error(`The ${part} of an endpoint has a schema that this trial does not compile.`)
  }
  const checked = (part: string, check: string, value: string, texts: boolean): void => {
    lines.push(
      `let ${part} = ${check}(${value}, "/${part}", 0, ${texts})`,
      `issues += ${part}.issues`,
    )
  }
  const [params, query, body] = [of('params'), of('query'), of('body')]
  if (params) checked('params', params.check, 'paramFields(asked)', true)
  if (query) checked('query', query.check, queryCall(query.schema), true)
  const input = inputs.find(({ part }) => part === 'body')
  const reader = body && input && sure.reader(body.check, input)
  if (body) {
    const missing = schemas.bodyOptional === true ? '' : 'issues += issue("/body", "Required")'
    const slowly = `match bodyJson(request.body) { Err(wrong) { if wrong == ${text(HALF)} { return Err(wrong) } issues += issue("/body", "Invalid JSON") } Ok(json) { if json == Json.Missing { ${missing} } else { body = ${body.check}(json, "/body", 0, false) issues += body.issues } } }`
    lines.push(
      'var body = Checked { value: Json.Missing, issues: emptyList<Issue>() }',
      ...(reader
        ? [`let read = ${reader}(request.body)`, `if read.isNone() { ${slowly} }`]
        : [slowly]),
    )
  }
  if (lines.length) {
    lines.unshift('var issues = emptyList<Issue>()')
    lines.push(
      `if issues.len > 0 { return Ok(invalid(${text(statusTitle(400))}, "The request is invalid.", issues)) }`,
    )
  }
  for (const { part, exact } of inputs) {
    if (!exact) continue
    // What was read the quick way is exact.
    const slowly = part === 'body' && reader ? 'read.isNone() && ' : ''
    lines.push(`if ${slowly}!${exact}(${part}.value) { return Err(${text(HALF)}) }`)
  }
  const given = [
    givenTo(hooks),
    ...inputs.map(({ part, taker }) => {
      if (!of(part)) throw new Error(`An endpoint takes \`${part}\` without a schema for it.`)
      const taken = `${taker}(${part}.value)`
      return part === 'body' && reader
        ? `(match read { Some(value) { value } None { ${taken} } })`
        : taken
    }),
  ]
  if (timeout > 0 && (lasts || (body && !reader))) lines.unshift(`timeLimit(${timeout})`)
  else if (timeout > 0 && reader)
    lines.unshift(`if request.body.len > ${DUORYN_SHORT_BODY} { timeLimit(${timeout}) }`)
  lines.push(`return ${fn}(${given.join(', ')})`)
  return `private fn ${name}(${takenBy(hooks)}) -> Result<Answer> uses ${uses} {\n    ${lines.join('\n    ')}\n}`
}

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
  /** The app has `init`, which its JavaScript runs: nothing of the app answers before. */
  readonly begins?: boolean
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

/** How the server lets the JavaScript answer, and what it makes of an answer or an error of its own. */
const helpers = (
  { timeout, waiting, paged, ahead, behind, told }: MainParts,
  uses: string,
): string => `/// The sockets of what answers behind this program.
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
private fn beside(request: Request) -> Response uses ${uses} {
    // What may stay open for hours leaves some places to the requests that end.
    let most = if requestHeader("accept").contains("text/event-stream") { max(1, WAITING - BESIDE) } else { WAITING }
    if waitingRequests() >= most || (wantsSocket() && !roomForSocket()) { return full() }
    match passed(request, BEHIND, ${timeout > 0 ? timeout + DUORYN_PATIENCE : DUORYN_SERVER_SECONDS * 1000}) {
        Ok(response) { return response }
        Err(reason) {
            if isFull(reason) { return full() }
            if !hasLeft(reason) { eprint("[fyrqo] " + request.method + " " + request.path + ": no answer of ${behind.name}: " + reason) }
            return refused(502, title(502))
        }
    }
}

/// What an endpoint threw, as an answer. The text of other errors is for the log alone.
private fn thrown(route: Int, text: Text) -> Answer uses console, net {
    let error = thrownWith(text)
    let reason = error.reason
    if reason.startsWith(${text(ANSWER)}) {
        let end = reason.indexOf(" ")
        let status = parseInt(reason.slice(1, end)).getOr(500)
        return ${paged ? 'variedOnAccept(' : '('}madeFor(failure(status, title(status), reason.slice(end + 1)), error.given))
    }
    eprint("[fyrqo] route " + PATTERNS[route] + ": Error: " + reason.slice(1))
    return ${paged ? 'variedOnAccept(' : '('}madeFor(failure(500, title(500), "Something went wrong"), error.given))
}

/// The answer of this program for what a route threw, or none where the JavaScript makes it.
private fn failed(route: Int, reason: Text) -> Option<Answer> uses console, net {
    // The page of an error is made by the JavaScript, which knows all of the app's.
    if isPage(route) { return if isAlone(route) { ledAway(reason) } else { None<Answer>() } }
    let why = thrownWith(reason).reason
    // A cut may go through a character, and only the JavaScript has halves of one.
    return if why == ${text(HALF)}${told ? ` || !why.startsWith(${text(ANSWER)})` : ''} { None<Answer>() } else { Some(thrown(route, reason)) }
}

/// Whether a request has had its turn. False: the machine is full and too many wait.
private fn hasTurn(slow: Bool) -> Bool uses clock, env, net, workspace { return TARGET == 0 || mayStart(PATIENCE, MOST, slow) }

/// Lets the JavaScript answer once the request has had its turn.
private fn inTurn(request: Request) -> Response uses ${uses} { return if hasTurn(true) { beside(request) } else { full() } }

/// An answer of this program with its headers, and what the app's config adds to each or takes away.
private fn own(route: Int, request: Request, answer: Answer) -> Response uses net, console {
    var response = answer.response
    let mine = answer.own && ["GET", "HEAD"].contains(request.method)
    for i in 0..answer.names.len {
        if isTaken(route, answer.names[i]) { continue }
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
    if mine && !answer.names.contains("cache-control") && !answer.names.contains("location") { responseHeader("cache-control", "private") }
    configured(route, answer.names)
${ahead ? `    if !["GET", "HEAD"].contains(request.method) && response.status < 400 { responseHeader("clear-site-data", ${text(CLEAR_PAGES_AHEAD)}) }\n` : ''}    return response
}`

/** The headers of the config, by the numbers of the routes: which its rules take away, and which they set. */
function configured(sets: readonly SetHeaders[]): string {
  const groups = new Map<string, { set: SetHeaders; routes: number[] }>()
  sets.forEach((set, i) => {
    const key = JSON.stringify(set)
    const group = groups.get(key) ?? { set, routes: [] }
    group.routes.push(i)
    groups.set(key, group)
  })
  const of = (code: (set: SetHeaders) => string, none: string): string => {
    const all = [...groups.values()].map(({ set, routes }) => ({ routes, does: code(set) }))
    const [first] = all
    if (first && all.every(({ does }) => does === first.does)) return first.does || none
    const some = all.filter(({ does }) => does)
    return `match route { ${some.map(({ routes, does }) => `${routes.join(', ')} { ${does} }`).join(' ')} else { ${none} } }`
  }
  const removed = of((set) => {
    const names = set.flatMap(([name, value]) => (value === null ? [name] : []))
    return names.length ? `${listText(names)}.contains(name)` : ''
  }, 'false')
  const added = of(
    (set) =>
      set
        .flatMap(([name, value]) =>
          value === null
            ? []
            : [
                `if !names.contains(${text(name)}) { responseHeader(${text(name)}, ${text(value)}) }`,
              ],
        )
        .join('\n    '),
    '',
  )
  return `/// Whether the config takes the header \`name\` away from the answers of a route.
private fn isTaken(route: Int, name: Text) -> Bool { return ${removed} }
/// Sets the headers of the config that an answer has not set itself.
private fn configured(route: Int, names: List<Text>) uses net {
    ${added}
}`
}

/** What the program does before its first request. */
const start = (
  workers: number | undefined,
  bodyLimit: number,
  behind: Behind,
  uses: string,
  /** Constants that the workers share, as each makes those of its own that are not there when it starts. */
  shared: readonly string[],
  begins: boolean | undefined,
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
${begins ? '    openGate()\n    if TARGET > 0 {\n' : '    if TARGET > 0 {\n        openGate()\n'}        runEvery(max(1, parseInt(environment("${DUORYN_GATE_INTERVAL}").getOr(""))?), watch)
    }
${shared.map((name) => `    let _ = ${name}\n`).join('')}    serveHttp(answer, workers, ${DUORYN_SERVER_SECONDS})
}`

/** For each route, the methods that this program answers and the function for each. */
type OwnRoutes = readonly (readonly {
  method: string
  name: string
  page?: boolean
  /** Of a page: no other part of it has a loader that has its say before a redirect. */
  alone?: boolean
  /** Of an endpoint: it does more than answer. */
  acts?: boolean | undefined
}[])[]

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
      const calls = all.map((e) => `${asks(e.method)} { return Ok(Some(${e.name}(${given})?)) }`)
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
  },
  {
    operations,
    roots,
    sure,
  }: { operations: Json; roots: ReadonlyMap<string, string>; sure: SureChecks },
): { own: OwnRoutes; runners: string[] } {
  const { routes, timeout, uses, lasts, hooks } = parts
  const runners: string[] = []
  const own = sorted.map((pattern, i) => {
    const { file, page } = routes.find((route) => route.pattern === pattern) ?? {}
    if (page) {
      const made = endpoints.find((e) => e.file === file)
      if (!made) return []
      const name = `page_${i}`
      const all = [...(made.layouts ?? []), made.name]
      const limit = timeout > 0 && all.some(lasts) ? `timeLimit(${timeout})` : ''
      runners.push(
        pageCode(name, all, page.frame, {
          cache: CACHE_PAGE,
          uses,
          limit,
          islands: made.islands,
          hooks,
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
        const all = isRecord(schemas) ? schemas : {}
        const time = { timeout, lasts: lasts(endpoint.name), hooks }
        runners.push(runner(name, endpoint, all, roots, sure, uses, time))
        return { method, name, acts: endpoint.acts }
      })
  })
  return { own, runners }
}

/** What the program may do: its own effects and those of the app's `.duo` files. Calls to other servers and new ids need `random`. */
const effectsOf = (needs: readonly string[], random: boolean): string => {
  const own = ['clock', 'connect', 'console', 'env', 'files', 'net', 'workspace']
  return [...new Set([...own, ...needs, ...(random ? ['random'] : [])])].sort().join(', ')
}

/** The generated main of the server. */
export function serverMain(
  { code, modules, endpoints, hooks }: Pick<ServerText, 'code' | 'modules' | 'endpoints' | 'hooks'>,
  parts: MainParts,
): string {
  const { patterns, routes, operations, duo, bodyLimit, workers, paged, files, behind } = parts
  const asks = code.includes(`callOut(${CALLS}, `)
  const wants = asksFor(code)
  const uses = effectsOf(duo.needs, asks || wants.id)
  const lasts = lastingIn(code)
  const live = endpoints.some(({ islands }) => islands)
  const scripts = endpoints.some(({ islands }) => islands === 'load') && parts.islands?.scripts
  const nodes = new Map<string, CheckNode>()
  const { emitted, roots } = checksOf(operations, (name, node) => {
    nodes.set(name, node)
    return duorynCheck(name, node)
  })
  const sorted = [...patterns].sort(byPrecedence)
  const matched = sorted.map(partsOf)
  const checks = { operations, roots, sure: new SureChecks(nodes) }
  const { own, runners } = runnersOf(
    sorted,
    endpoints,
    { ...parts, uses, lasts, hooks: hasHooks(hooks) },
    checks,
  )
  const titles = Object.entries(STATUS_TITLES).map(
    ([status, title]) => `${status} { ${text(title)} }`,
  )
  return `// Generated by fyrqo. Do not edit.
use http
use web
use server
use pass
use files
use gate
${asks ? 'use calls\n' : ''}${live ? 'use islands\n' : ''}${[...new Set([...modules, ...(routes.some(({ page }) => page) ? ['web'] : [])])].map((name) => `use ${name}\n`).join('')}${Array.from({ length: duo.modules }, (_, i) => `use m${i}`).join('\n')}

${asks ? `${callsCode(parts.calls)}\n\n` : ''}${scripts ? `${scripts}\n\n` : ''}${code.replaceAll(ENDPOINT_NEEDS, uses)}
${[...duo.code, ...emitted, ...checks.sure.code, ...runners].join('\n\n')}

private const ROUTES: List<List<Part>> = [${matched.map((p) => p.parts).join(', ')}]
private const NAMES: List<List<Text>> = [${matched.map((p) => listText(p.names)).join(', ')}]
private const PATTERNS: List<Text> = ${listText(sorted.map((pattern) => pattern.slice(1)))}
/// Where the addresses without parameters lead, as \`matchPath\` says: they are looked up as they are sent.
private const PLACES: Map<Text, Int> = placesOf(ROUTES, ${listText(sorted.filter(isPlainPath))})
${parts.begins ? `private const BEGINS: Text uses env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_BEGUN}"\n` : ''}private const ALL_BEHIND: Bool uses env = environment("${DUORYN_ALL_BEHIND}").getOr("") != ""
${files ? `private const FILES: FileTable uses clock, env, files = fileTable(environment("${DUORYN_FILES}").getOr(""), environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_FILE_TABLE}", ${DUORYN_FILE_KEPT}, parseInt(environment("${DUORYN_FILES_KEPT_ENV}").getOr("")).getOr(0))\n` : ''}
private fn title(status: Int) -> Text { return match status { ${titles.join(' ')} else { "Error" } } }

private fn refused(status: Int, detail: Text) -> Response uses net {
    responseHeader("cache-control", "no-store")
    return failure(status, title(status), detail).response
}

/// Whether an endpoint in this program answers. The JavaScript has the others.
${whetherOf('isMine', own, () => true)}
${whether('isPage', own, ({ page }) => page)}
${whether('isAlone', own, ({ alone }) => alone)}
${hooks.after.some(({ throws }) => throws) ? `/// Whether it does something that must not be done twice.\n${whetherOf('isOnce', own, ({ acts }) => acts)}\n` : ''}
${calledCode({
  hooks,
  calls: callsOf(own, hasHooks(hooks)),
  asks: wants,
  ids: sorted,
  uses,
  limit: (all) => (parts.timeout > 0 && all.some(lasts) ? `timeLimit(${parts.timeout})` : ''),
})}

${configured(sorted.map((pattern) => routes.find((r) => r.pattern === pattern)?.set ?? []))}

${helpers(parts, uses)}

/// The answer of this program to a request for one of its routes.
private fn routed(route: Int, asked: Asked, request: Request) -> Response uses ${uses} {
    if !isMine(route, request.method)${wants.site ? ' || !isSite(askedHost())' : ''} { return inTurn(request) }
${paged ? '    // An endpoint runs once, so who has to answer its error is known before: a browser gets a page.\n    if !isPage(route) && requestHeader("accept").contains("text/html") { return inTurn(request) }\n' : ''}    var slow = TARGET > 0 && isSlow(route)
    if slow { match mayCalculate(route, PATIENCE, MOST) { Some(calculates) { slow = calculates } None { return full() } } }
    if !slow && !hasTurn(false) { return full() }
    let begun = if TARGET > 0 { monotonicNanos() } else { 0 }
    let since = if TARGET > 0 { awakeBefore(route) } else { emptyList<Int>() }
    let made = called(route, asked, request)
    if TARGET > 0 { hasTaken(route, slow, begun, since) }
    match made {
        Ok(one) { match one { Some(response) { return own(route, request, response) } None { return inTurn(request) } } }
        Err(reason) { match failed(route, reason) { Some(answer) { return own(route, request, answer) } None { return beside(request) } } }
    }
}

fn answer(request: Request) -> Response uses ${uses} {
    if bodyTooLarge() { return failure(413, title(413), "Request body is larger than ${bodyLimit} bytes").response }
    let target = requestTarget()
    let sent = target.slice(0, target.indexOf("?"))
    // Health checks and their like never wait, and only the server beside knows their answers.
    if OPEN.contains(sent) { return beside(request) }
${files ? '    if FILES.files.get(sent).isSome() {\n        if !hasTurn(false) { return full() }\n        match sentFile(FILES, request, sent) { Some(response) { return response } None { } }\n    }\n' : ''}${parts.begins ? '    if !hasBegun(BEGINS) { return beside(request) }\n' : ''}    // Another form of an address, and a form that a page has sent, are the app's to look at.
    if ALL_BEHIND || (request.body.len > 0 && isForm(request.method)) { return inTurn(request) }
    let place = PLACES.getOr(sent, -1)
    if place >= 0 { return routed(place, Asked { path: sent, method: request.method, names: emptyList<Text>(), params: emptyList<Option<Text>>(), id: "", route: "" }, request) }
    let path = webPath(sent)
    if withoutSlash(path).isSome() { return inTurn(request) }
    match matchPath(ROUTES, path) {
        Err(_reason) { return inTurn(request) }
        Ok(found) {
            match found {
                None { return inTurn(request) }
                Some(at) { return routed(at.route, Asked { path: path, method: request.method, names: NAMES[at.route], params: at.params, id: "", route: "" }, request) }
            }
        }
    }
}

${start(workers, bodyLimit, behind, uses, ['ROUTES', 'NAMES', 'PATTERNS', 'PLACES', 'BEHIND', 'OPEN', ...(files ? ['FILES'] : []), ...(scripts ? [ISLAND_SCRIPTS] : [])], parts.begins)}
`
}

/** A part of the server that is no generated code. */
const part = (name: string): string =>
  readFileSync(join(import.meta.dir, '../compiler/duoryn/server', name), 'utf8')

/** Why the input of an endpoint can't be checked in Duoryn, by the pattern of its route. */
function unchecked(operations: Json): Map<string, string> {
  const { roots } = checksOf(operations, duorynCheck, checkedByLibrary)
  const why = new Map<string, string>()
  for (const [name, schemas] of Object.entries(operations)) {
    if (!isRecord(schemas)) continue
    const given = ['params', 'query', 'body'].map((at) => schemas[at]).filter(isRecord)
    const reason =
      portableError({ [name]: schemas }) ??
      (given.every((schema) => roots.has(JSON.stringify(schema)))
        ? undefined
        : 'a schema of it has no check in Duoryn yet')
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
  /** What of `routes` stays JavaScript, and why. */
  readonly stays: readonly { readonly pattern: string; readonly why: string }[]
  /** Why none of `routes` has a form: a hook, which runs before all of them, has none. */
  readonly around: string | undefined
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

/** Compiles the server: the endpoints and pages of `routes` that have a form in Duoryn, and the way to the JavaScript for the rest. */
export async function buildDuoServer(
  config: DuoConfig,
  { routes, ...parts }: Omit<MainParts, 'duo'>,
): Promise<DuoServer> {
  const { root } = config
  const without = unchecked(parts.operations)
  const tried = routes.filter(({ pattern }) => !without.has(pattern))
  const pages = pagesIn(root, tried, parts.islands)
  const sources = new Map(
    tried.flatMap(({ file, page }) => (page ? [] : [[file, readFileSync(file, 'utf8')] as const])),
  )
  let files: readonly DuoOutput[] = []
  let code: readonly string[] = []
  const called = async (names: readonly string[]): Promise<readonly DuoCallable[]> => {
    files = await Promise.all(names.map((name) => compileDuo(config, duoFile(config, name))))
    const made = callables(files)
    code = made.code
    return made.all
  }
  const { stays, around, ...compiled }: ServerText = tried.length
    ? await duorynServer(root, sources, called, pages, {
        perHost: !!parts.calls?.connectionsPerHost,
        compared: parts.compared && new Set(parts.compared),
        told: parts.told,
        schemas: (file, method) => {
          const route = tried.find((one) => one.file === file && !one.page)
          const schemas = route && parts.operations[`${method} ${route.pattern}`]
          return isRecord(schemas) ? schemas : undefined
        },
        hooks: parts.hooks
          ? { ...parts.hooks, text: readFileSync(parts.hooks.file, 'utf8') }
          : undefined,
      })
    : NO_SERVER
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
  const patternOf = (of: string): string => tried.find((r) => r.file === of)?.pattern ?? of
  const [first] = around ?? []
  return {
    file,
    around:
      first &&
      `${relative(root, first.file)}, line ${first.line}: ${first.reason.replace(/\.$/, '')}`,
    answers: compiled.endpoints.map((e) => `${e.method} ${patternOf(e.file)}`),
    stays: [
      ...routes.flatMap(({ pattern, file: of, page }) => {
        const why = without.get(pattern)
        if (why) return [{ pattern, why }]
        // The first reason of a file that has no other: one is enough to know where to look.
        const files = page ? page.parts.map((part) => part.file) : [of]
        const error = stays.find((e) => files.includes(e.file))
        if (!error) return []
        const where = error.file === of ? '' : `${relative(root, error.file)}, `
        return [{ pattern, why: `${where}line ${error.line}: ${error.reason}` }]
      }),
    ],
  }
}
