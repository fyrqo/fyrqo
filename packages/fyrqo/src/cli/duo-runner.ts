/** The function of the program that checks the input of one endpoint and calls it. */
import { type Endpoint, type EndpointInput, HALF, text } from '#compiler/duoryn'
import { DUORYN_SHORT_BODY } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import { statusTitle } from '#config/http'
import { fields, mayList, onlyList } from '#openapi/portable'
import { givenTo, innerCode, STATE, takenBy } from './duo-hooks.ts'
import type { SureChecks } from './validator-duoryn-sure.ts'

type Json = Record<string, unknown>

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

/** The check that `schema` has among `roots`, if it says anything. */
const checkOf = (schema: unknown, roots: ReadonlyMap<string, string>): string | undefined =>
  isRecord(schema) ? roots.get(JSON.stringify(schema)) : undefined

/** The check of the `search` schema of a route, and the call of it. */
function searchCheck(schemas: unknown, roots: ReadonlyMap<string, string>): string | undefined {
  const schema = isRecord(schemas) ? schemas.query : undefined
  if (!isRecord(schema)) return undefined
  const check = roots.get(JSON.stringify(schema))
  if (!check) throw new Error('A `search` has a schema that this trial does not compile.')
  return `${check}(${queryCall(schema)}, "/search", 0, true)`
}

/** What an object may say of itself and still let any query pass once the wrong fields are left out. */
const LENIENT = new Set(['type', 'properties', 'additionalProperties'])

/** Whether some query is refused although wrong fields count as missing ones. */
const mayRefuse = (schemas: unknown): boolean => {
  const query = isRecord(schemas) ? schemas.query : undefined
  if (!isRecord(query)) return false
  const { required } = query
  return (
    (Array.isArray(required) && required.length > 0) ||
    Object.keys(query).some((key) => key !== 'required' && !LENIENT.has(key))
  )
}

/**
 * What a route does with its query when its code names `search`, or when a query may be refused. One that the schema does
 * not take is for the JavaScript, which puts in what is missing, or refuses it.
 */
export function searchCode(
  schemas: unknown,
  roots: ReadonlyMap<string, string>,
  inputs: readonly EndpointInput[],
): { lines: string[]; given?: string } | undefined {
  const input = inputs.find(({ part }) => part === 'search')
  const check = (input || mayRefuse(schemas)) && searchCheck(schemas, roots)
  if (!check) return undefined
  const exact = input?.exact ? ` || !${input.exact}(search.value)` : ''
  return {
    lines: [
      `let search = ${check}`,
      `if search.issues.len > 0${exact} { return Err(${text(HALF)}) }`,
    ],
    ...(input && { given: `${input.taker}(search.value)` }),
  }
}

/** The name of the function with `searchRefused`. */
export const REFUSED_SEARCH = 'isWrongSearch'

/**
 * Whether the query of a route does not fit its `search`, which the JavaScript answers with a 400 before all else of the
 * route. `searches`: that of each route. None: no route has one.
 */
export function searchRefused(
  searches: readonly unknown[],
  roots: ReadonlyMap<string, string>,
): string | undefined {
  const cases = searches.flatMap((schemas, i) => {
    const check = searchCheck(schemas, roots)
    return check ? [`${i} { ${check}.issues.len > 0 }`] : []
  })
  return cases.length
    ? `/// Whether the query does not fit the \`search\` of the route.
private fn ${REFUSED_SEARCH}(route: Int) -> Bool uses net { return match route { ${cases.join(' ')} else { false } } }`
    : undefined
}

/**
 * The function `name`, which compares what `made` answers with the schemas that the endpoint declares for each status
 * (`api.validateResponses`). `undefined` for one without any.
 */
export function responseCheck(
  name: string,
  made: string,
  operation: string,
  responses: unknown,
  roots: ReadonlyMap<string, string>,
  { uses, hooks }: { uses: string; hooks: boolean },
): string | undefined {
  if (!isRecord(responses)) return undefined
  const check = (schema: unknown): string => {
    const one = checkOf(schema, roots)
    return one
      ? `wrongIn(made.response.body, json => ${one}(json, "", 0, false).issues)?`
      : 'emptyList<Issue>()'
  }
  const { default: others, ...own } = responses
  const cases = Object.entries(own).map(([status, schema]) => `${status} { ${check(schema)} }`)
  const said = `"The " + intText(status) + ${text(` response of ${operation} does not match its schema.`)}`
  return `private fn ${name}(${takenBy(hooks)}) -> Result<Answer> uses ${uses} {
    let made = ${made}(asked, ${hooks ? `${STATE}, ` : ''}request)?
    let status = made.response.status
    if request.method == "HEAD" || !isJsonType(made.response.contentType) { return Ok(made) }
    let issues = match status { ${cases.join(' ')} else { ${check(others)} } }
    return Ok(if issues.len == 0 { made } else { mismatch(${text(statusTitle(500))}, ${said}, issues) })
}`
}

/**
 * The function `name`, which runs the action of a page through `made`. What is no answer is for the JavaScript, which
 * draws the page: it runs the action again, unless that has done what must not be done twice. `page`: the function that
 * draws the page here. What goes wrong in it is for the JavaScript too.
 */
export const actionCode = (
  name: string,
  made: string,
  uses: string,
  hooks: boolean,
  page: string | undefined,
  /** The app has sessions: the page sees what the action did to that of the visitor. */
  sessions: boolean,
): string => `private fn ${name}(${takenBy(hooks)}) -> Result<Answer> uses ${uses} {
    match ${made}(asked, ${hooks ? `${STATE}, ` : ''}request) {
        Ok(answer) { return Ok(answer) }
        Err(reason) {
            match ledAway(reason) { Some(answer) { return Ok(answer) } None { } }
            let outcome = if hasDone() { outcomeOf(reason) } else { ${text(HALF)} }${
              page
                ? `
            let gave = thrownWith(reason)
            if isOutcome(gave.reason) { match ${page}(${sessions ? 'sessionNow(asked, gave.given)' : 'asked'}, ${hooks ? `${STATE}, ` : ''}request, gave) { Ok(answer) { return Ok(answer) } Err(_why) { } } }`
                : ''
            }
            return Err(outcome)
        }
    }
}`

/**
 * The function that checks the input of an endpoint and calls it. `schemas`: of `operations.json`. `lasts`: whether the
 * endpoint can take long. A timer costs about as much as a third of a short request, so a short body of a simple schema
 * has none. Other schemas, such as those with a choice between several, keep it.
 */
export function runner(
  name: string,
  { name: fn, inputs, own }: Endpoint,
  schemas: Json,
  roots: ReadonlyMap<string, string>,
  sure: SureChecks,
  uses: string,
  {
    timeout,
    lasts,
    hooks,
    cache,
    search,
  }: {
    timeout: number
    lasts: boolean
    hooks: boolean
    cache: string | undefined
    search: ReturnType<typeof searchCode>
  },
): string {
  const lines: string[] = []
  const refusal = `invalid(400, ${text(statusTitle(400))}, "The request is invalid.", issues)`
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
  const hooked = own?.before.flatMap((hook) => hook.inputs) ?? []
  // The quick way makes the value of the endpoint alone.
  const isShared = hooked.some(({ part }) => part === 'body')
  const reader = body && input && !isShared && sure.reader(body.check, input)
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
      `if issues.len > 0 { return Ok(${own ? `madeFor(${refusal}, ${STATE}.given)` : refusal}) }`,
    )
  }
  for (const { part, exact } of [...inputs, ...hooked]) {
    if (!exact || part === 'search') continue
    // What was read the quick way is exact.
    const slowly = part === 'body' && reader ? 'read.isNone() && ' : ''
    lines.push(`if ${slowly}!${exact}(${part}.value) { return Err(${text(HALF)}) }`)
  }
  if (search) lines.unshift(...search.lines)
  const taken = ({ part, taker }: EndpointInput): string => {
    if (part === 'search' && search?.given) return search.given
    if (!of(part)) throw new Error(`An endpoint takes \`${part}\` without a schema for it.`)
    const slowly = `${taker}(${part}.value)`
    return part === 'body' && reader
      ? `(match read { Some(value) { value } None { ${slowly} } })`
      : slowly
  }
  const inner = own && innerCode(own, taken)
  const given = [inner ? `asked, ${inner.locals}` : givenTo(hooks), ...inputs.map(taken)]
  if (timeout > 0 && (lasts || (body && !reader))) lines.unshift(`timeLimit(${timeout})`)
  else if (timeout > 0 && reader)
    lines.unshift(`if request.body.len > ${DUORYN_SHORT_BODY} { timeLimit(${timeout}) }`)
  const call = `${fn}(${given.join(', ')})`
  if (inner) lines.push(...inner.first, ...inner.answer(call))
  const answer = inner ? 'Ok(answer)' : call
  const before = hooks && !inner ? `${STATE}.given.names.contains("cache-control")` : 'false'
  lines.push(
    `return ${cache === undefined ? answer : `cachedAs(${answer}?, ${text(cache)}, ${before})`}`,
  )
  return `private fn ${name}(${takenBy(hooks)}) -> Result<Answer> uses ${uses} {\n    ${lines.join('\n    ')}\n}`
}
