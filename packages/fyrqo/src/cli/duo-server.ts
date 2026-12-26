/**
 * A server in Duoryn for an app's JSON endpoints (RFC 0046, step 8, a trial): the endpoints compiled from TypeScript, the
 * checks of their schemas, the app's `.duo` functions, and a generated main with the routes.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  ANSWER,
  type DuoCallable,
  duorynServer,
  ENDPOINT_NEEDS,
  type Endpoint,
  PLAIN,
  type ServerText,
  text,
} from '#compiler/duoryn/build'
import { FLAG, listOf, NUMBER, TEXT, type Type } from '#compiler/targets/types'
import { BODY_LIMIT, ENV_WORKERS, REQUEST_TIMEOUT } from '#config/defaults'
import { SCHEMA_MAX_ISSUES } from '#config/defaults-schema'
import { isRecord } from '#config/guards'
import { STATUS_TITLES, statusTitle } from '#config/http'
import { fields, mayList, onlyList } from '#openapi/fields'
import { byPrecedence } from '#router/match'
import {
  compileDuo,
  compileDuoProgram,
  type DuoConfig,
  type DuoOutput,
  duoSources,
} from './duo-compiler.ts'
import { duoFile } from './duo-types.ts'
import { checksOf } from './validator-code.ts'
import { duorynCheck } from './validator-duoryn.ts'

/** An endpoint file of the app and the pattern of its route. */
export interface ServedRoute {
  readonly pattern: string
  readonly file: string
}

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
      all.push({ name, params: known, gives, from: `duo:${file.name}`, exported: fn.name })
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
function partsOf(pattern: string): { parts: string; names: string[] } {
  const names: string[] = []
  const parts = pattern
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const [, maybe, rest, one] =
        /^(?:\[\[(\w+)\]\]|\[\.\.\.(\w+)\]|\[(\w+)\])$/.exec(segment) ?? []
      const name = maybe ?? rest ?? one
      if (!name && /[[\]]/.test(segment))
        throw new Error(`The route ${pattern} has a part that this trial does not compile.`)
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

const listText = (all: readonly string[]): string =>
  all.length ? `[${all.map(text).join(', ')}]` : 'emptyList<Text>()'

/** The call that makes `searchParams` what the schema of a query checks. */
function queryCall(schema: Json): string {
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

/** The function that checks the input of an endpoint and calls it. `schemas`: of `operations.json`. */
function runner(
  name: string,
  { name: fn, inputs }: Endpoint,
  schemas: Json,
  roots: ReadonlyMap<string, string>,
  uses: string,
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
  if (body) {
    const missing = schemas.bodyOptional === true ? '' : 'issues += issue("/body", "Required")'
    lines.push(
      'var body = Checked { value: Json.Missing, issues: emptyList<Issue>() }',
      `match bodyJson(request.body) { Err(_wrong) { issues += issue("/body", "Invalid JSON") } Ok(json) { if json == Json.Missing { ${missing} } else { body = ${body.check}(json, "/body", 0, false) issues += body.issues } } }`,
    )
  }
  if (lines.length) {
    lines.unshift('var issues = emptyList<Issue>()')
    lines.push(
      `if issues.len > 0 { return Ok(invalid(${text(statusTitle(400))}, "The request is invalid.", issues)) }`,
    )
  }
  const given = [
    'asked',
    ...inputs.map(({ part, taker }) => {
      if (!of(part)) throw new Error(`An endpoint takes \`${part}\` without a schema for it.`)
      return `${taker}(${part}.value)`
    }),
  ]
  lines.push(`return ${fn}(${given.join(', ')})`)
  return `private fn ${name}(asked: Asked, request: Request) -> Result<Response> uses ${uses} {\n    ${lines.join('\n    ')}\n}`
}

/** The generated main of the server. */
export function serverMain(
  routes: readonly ServedRoute[],
  { code, endpoints }: ServerText,
  operations: Json,
  duo: { modules: number; code: readonly string[]; needs: readonly string[] },
): string {
  const uses = [...new Set(['net', 'console', ...duo.needs])].sort().join(', ')
  const { emitted, roots } = checksOf(operations, duorynCheck)
  const sorted = [...routes].sort((a, b) => byPrecedence(a.pattern, b.pattern))
  const parts = sorted.map(({ pattern }) => partsOf(pattern))
  const runners: string[] = []
  const cases = sorted.map(({ pattern, file }, i) => {
    const own = endpoints.filter((e) => e.file === file)
    const allow = own.map(({ method }) => method).join(', ')
    const methods = own.map((endpoint) => {
      const { method } = endpoint
      const schemas = operations[`${method} ${pattern}`]
      const name = `run_${i}_${method}`
      runners.push(runner(name, endpoint, isRecord(schemas) ? schemas : {}, roots, uses))
      return `${text(method)}${method === 'GET' ? ', "HEAD"' : ''} { return ${name}(asked, request) }`
    })
    return `        ${i} { match request.method { ${methods.join(' ')} else { responseHeader("allow", ${text(allow)}) return Ok(refused(405, "Method Not Allowed")) } } }`
  })
  const titles = Object.entries(STATUS_TITLES).map(
    ([status, title]) => `${status} { ${text(title)} }`,
  )
  return `// Generated by fyrqo. Do not edit.
use http
use web
use server
${Array.from({ length: duo.modules }, (_, i) => `use m${i}`).join('\n')}

${code.replaceAll(ENDPOINT_NEEDS, uses)}
${[...duo.code, ...emitted, ...runners].join('\n\n')}

private const ROUTES: List<List<Part>> = [${parts.map((p) => p.parts).join(', ')}]
private const NAMES: List<List<Text>> = [${parts.map((p) => listText(p.names)).join(', ')}]
private const PATTERNS: List<Text> = ${listText(sorted.map(({ pattern }) => pattern.slice(1)))}

private fn title(status: Int) -> Text { return match status { ${titles.join(' ')} else { "Error" } } }

private fn refused(status: Int, detail: Text) -> Response uses net {
    responseHeader("cache-control", "no-store")
    return failure(status, title(status), detail)
}

private fn called(route: Int, asked: Asked, request: Request) -> Result<Response> uses ${uses} {
    match route {
${cases.join('\n')}
        else { return Ok(refused(404, "Not found")) }
    }
}

/// What an endpoint threw, as an answer. The text of other errors is for the log alone.
private fn thrown(route: Int, reason: Text) -> Response uses console {
    if reason.startsWith(${text(ANSWER)}) {
        let end = reason.indexOf(" ")
        let status = parseInt(reason.slice(1, end)).getOr(500)
        return failure(status, title(status), reason.slice(end + 1))
    }
    eprint("[fyrqo] route " + PATTERNS[route] + ": Error: " + reason.slice(1))
    return failure(500, title(500), "Something went wrong")
}

fn answer(request: Request) -> Response uses ${uses} {
    if bodyTooLarge() { return refused(413, "Payload Too Large") }
    let target = requestTarget()
    let end = target.indexOf("?")
    var path = target.slice(0, end)
    if path.len > 1 && path.endsWith("/") {
        while path.len > 1 && path.endsWith("/") { path = path.slice(0, path.len - 1) }
        responseHeader("location", path + target.slice(end))
        return Response { status: 308, contentType: "", body: "" }
    }
    match matchPath(ROUTES, path) {
        Err(_reason) { return refused(400, title(400)) }
        Ok(found) {
            match found {
                None { return refused(404, "Not found") }
                Some(at) {
                    // Forms are not part of the trial. No page of another site can send any other body without asking.
                    if request.body.len > 0 && isForm(request.method) { return refused(415, title(415)) }
                    let asked = Asked { path: path, method: request.method, names: NAMES[at.route], params: at.params }
                    match called(at.route, asked, request) { Ok(response) { return response } Err(reason) { return thrown(at.route, reason) } }
                }
            }
        }
    }
}

fn main() uses ${[...new Set([...uses.split(', '), 'env'])].sort().join(', ')} {
    let port = parseInt(environment("PORT").getOr("3000"))?
    let host = environment("HOST").getOr("0.0.0.0")
    let workers = parseInt(environment("${ENV_WORKERS}").getOr("4"))?
    bodyLimit(${BODY_LIMIT}, true)
    let at = listenOn(host, port)?
    print("Listening on http://" + host + ":" + intText(at))
    serveHttp(answer, workers, ${REQUEST_TIMEOUT / 1000})
}
`
}

const SERVER = join(import.meta.dir, '../compiler/duoryn/server/server.duo')

/** Compiles the server. Returns where the program is, or throws with every endpoint that has no Duoryn form. */
export async function buildDuoServer(
  config: DuoConfig,
  routes: readonly ServedRoute[],
  operations: Json,
): Promise<string> {
  const { root } = config
  const sources = new Map(routes.map(({ file }) => [file, readFileSync(file, 'utf8')] as const))
  const named = new Set(
    [...sources.values()].flatMap((code) =>
      [...code.matchAll(/['"]duo:([^'"]+)['"]/g)].map(([, n = '']) => n),
    ),
  )
  const files = await Promise.all(
    [...named].sort().map((name) => compileDuo(config, duoFile(config, name))),
  )
  const { all, code } = callables(files)
  const compiled = await duorynServer(root, sources, all)
  if (Array.isArray(compiled))
    throw new Error(
      `These endpoints have no form in Duoryn, and nothing else runs them with \`runtime: 'duoryn'\`:\n${compiled.map((e) => e.message.replaceAll(`${root}/`, '')).join('\n\n')}`,
    )
  const needs = files.flatMap((file) => file.functions.flatMap((fn) => fn.needs))
  const main = serverMain(routes, compiled, operations, { modules: files.length, code, needs })
  const runtime = readFileSync(SERVER, 'utf8').replace(
    /^const MOST_ISSUES = \d+$/m,
    `const MOST_ISSUES = ${SCHEMA_MAX_ISSUES}`,
  )
  return compileDuoProgram(
    config,
    'server',
    (from) => ({
      'main.duo': main,
      'server.duo': runtime,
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
}
