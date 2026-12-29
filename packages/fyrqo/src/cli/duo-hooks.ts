/** What the main of a server in Duoryn does around the code of its routes: the hooks of the app, and `ctx.requestId`. */
import { HALF, type HookList, type ServerHooks, text } from '#compiler/duoryn'
import { REQUEST_ID_HEADER } from '#config/defaults'

/** The parameter for what the hooks have left, of the functions that answer a route in an app that has some. */
export const STATE = 'state'

/** The file with the hooks of an app, and which it has. */
export interface AppHooks {
  readonly file: string
  readonly lists: readonly HookList[]
}

/** Whether the app has hooks around its routes. */
export const hasHooks = ({ handle, before, after }: ServerHooks): boolean =>
  handle !== undefined || before.length + after.length > 0

/** What a function of the app that answers a route is given of the request. */
export const givenTo = (hooks: boolean): string => (hooks ? `asked, ${STATE}.locals` : 'asked')

/** The parameters of a function that answers a route. */
export const takenBy = (hooks: boolean, request = 'request'): string =>
  `asked: Asked, ${hooks ? `${STATE}: Passed, ` : ''}${request}: Request`

/** Whether the code asks for the id of its request, for that of its route, or for the host that it was sent to. */
export const asksFor = (code: string): { id: boolean; route: boolean; site: boolean } => ({
  id: /\b_ctx\.id\b/.test(code),
  route: /\b_ctx\.route\b/.test(code),
  site: /\basked(Host|Href|Port)\(/.test(code),
})

const NONE = 'None<Answer>()'

/** The functions that get the answer of a route. */
export const lastOf = ({ handled, after }: ServerHooks): NonNullable<ServerHooks['handled']>[] => [
  ...after,
  ...(handled ? [handled] : []),
]

/** The code that lets the `after` hooks change an answer, the last of them first, and then `handle` around them. */
function leavingCode({ after, handled, needed }: ServerHooks, uses: string, limit: string): string {
  const call = (name: string): string => `${name}(asked, ${STATE}.locals, answer)`
  /** Its line. `failed`: what follows on an error that the JavaScript can't answer once more. */
  const line = ({ name, throws }: { name: string; throws: boolean }, failed: string): string =>
    throws
      ? `match ${call(name)} { Ok(next) { answer = next } Err(reason) { if !isOnce(route, asked.method) { return None<Answer>() }; ${failed} } }`
      : `answer = ${call(name)}`
  const steps = [...after].reverse()
  // The answer to an error of one passes no other of them, but `handle`.
  const stops = handled && steps.some(({ throws }) => throws)
  const failed = stops
    ? 'answer = thrown(route, reason); whole = false'
    : 'return Some(thrown(route, reason))'
  const lines = [
    ...(stops ? ['var whole = true'] : []),
    ...steps.map((step, i) =>
      stops && i > 0 ? `if whole { ${line(step, failed)} }` : line(step, failed),
    ),
    ...(handled ? [line(handled, 'return Some(thrown(route, reason))')] : []),
  ]
  // They run after the route has done its work, so what they need is looked for before that.
  const has = needed.map((field) => `${STATE}.locals.${field}.isSome()`).join(' && ') || 'true'
  return `/// Whether the hooks have left all that those after a route read. In JavaScript the rest is undefined.
private fn hasAll(${STATE}: Passed) -> Bool { return ${has} }

/// The answer of a route as the hooks after it let it go out, or none where one failed and the JavaScript may do it all again.
private fn leaving(route: Int, asked: Asked, ${STATE}: Passed, sent: Answer) -> Option<Answer> uses ${uses} {
${limit ? `    ${limit}\n` : ''}    var answer = sent
${lines.map((line) => `    ${line}\n`).join('')}    return Some(answer)
}`
}

/** `calls`: a line for each route with an answer of its own. `limit`: ends hooks that take too long. */
export function calledCode({
  hooks,
  calls,
  asks,
  ids,
  uses,
  limit,
}: {
  hooks: ServerHooks
  calls: string
  asks: { id: boolean; route: boolean }
  ids: readonly string[]
  uses: string
  limit: (hooks: readonly string[]) => string
}): string {
  const own = [
    ...(asks.id ? [`asked.id = requestId(${text(REQUEST_ID_HEADER)})`] : []),
    ...(asks.route ? ['asked.route = ROUTE_IDS[route]'] : []),
  ]
  const first = own.length ? ['var asked = sent', ...own] : []
  const given = own.length ? 'sent' : 'asked'
  const answers = (name: string, params: string, lines: readonly string[]): string =>
    `private fn ${name}(route: Int, ${params}) -> Result<Option<Answer>> uses ${uses} {
${lines.map((line) => `    ${line}\n`).join('')}    match route {
${calls}
        else { return Ok(${NONE}) }
    }
}`
  const list = asks.route
    ? `private const ROUTE_IDS: List<Text> = [${ids.map(text).join(', ')}]\n\n`
    : ''
  const about =
    '/// The answer of an endpoint in this program, or none where the JavaScript has it.\n'
  if (!hasHooks(hooks))
    return `${list}${about}${answers('called', `${given}: Asked, request: Request`, first)}`
  const { handle, before } = hooks
  const leaves = lastOf(hooks).length > 0
  // What one of them throws passes the `after` hooks too, with the locals that there are by then.
  const thrown = leaves
    ? `{
            let why = thrownAfter(reason, state.given)
            match failed(route, why) {
                Some(answer) { return Ok(Passed { answer: Some(answer), locals: state.locals, given: nothingGiven() }) }
                None { return Err(why) }
            }
        }`
    : '{ return Err(thrownAfter(reason, state.given)) }'
  const steps = before.map(
    (hook) => `    if state.answer.isSome() { return Ok(state) }
    match ${hook}(asked, state.locals) {
        Ok(next) { state = Passed { answer: next.answer, locals: next.locals, given: givenAfter(state.given, next.given) } }
        Err(reason) ${thrown}
    }
`,
  )
  const most = limit([...before, ...(handle ? [handle] : [])])
  const out = (answer: string): string =>
    leaves
      ? `match leaving(route, asked, ${STATE}, ${answer}) { Some(last) { return Ok(Some(last)) } None { return Err(${text(HALF)}) } }`
      : `return Ok(Some(${answer}))`
  const failed = leaves
    ? `let why = thrownAfter(reason, ${STATE}.given)
            match failed(route, why) { Some(answer) { ${out('answer')} } None { return Err(why) } }`
    : `return Err(thrownAfter(reason, ${STATE}.given))`
  // It runs around all of them, so its own answer passes none. After an error of it the JavaScript does all of it.
  const begun = handle
    ? `    var begun = Passed { answer: ${NONE}, locals: NO_LOCALS, given: nothingGiven() }
    match ${handle}(asked, NO_LOCALS) { Ok(next) { begun = next } Err(_reason) { return Ok(${NONE}) } }
    match begun.answer { Some(early) { return Ok(Some(madeFor(early, begun.given))) } None { } }
`
    : ''
  return `${list}/// What the hooks of the app do before the code of a route.
private fn before(${leaves ? 'route: Int, ' : ''}asked: Asked${handle ? ', begun: Passed' : ''}) -> Result<Passed> uses ${uses} {
${most ? `    ${most}\n` : ''}    ${steps.length ? 'var' : 'let'} state = ${handle ? 'begun' : `Passed { answer: ${NONE}, locals: NO_LOCALS, given: nothingGiven() }`}
${steps.join('')}    return Ok(state)
}

${leaves ? `${leavingCode(hooks, uses, limit(lastOf(hooks).map(({ name }) => name)))}\n\n` : ''}${answers('answered', takenBy(true), [])}

${about}private fn called(route: Int, ${given}: Asked, request: Request) -> Result<Option<Answer>> uses ${uses} {
${first.map((line) => `    ${line}\n`).join('')}${begun}    let ${STATE} = before(${leaves ? 'route, ' : ''}asked${handle ? ', begun' : ''})?
${leaves ? `    if !hasAll(${STATE}) { return Ok(${NONE}) }\n` : ''}    match ${STATE}.answer { Some(early) { ${out(`madeFor(early, ${STATE}.given)`)} } None { } }
    match answered(route, asked, ${STATE}, request) {
        Ok(one) { match one { Some(answer) { ${out(`madeFor(answer, ${STATE}.given)`)} } None { return Ok(${NONE}) } } }
        Err(reason) {
            ${failed}
        }
    }
}`
}
