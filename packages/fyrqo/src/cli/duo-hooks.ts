/** What the main of a server in Duoryn does around the code of its routes: the hooks of the app, and `ctx.requestId`. */
import { text } from '#compiler/duoryn'
import { REQUEST_ID_HEADER } from '#config/defaults'

/** The parameter for what the hooks have left, of the functions that answer a route in an app that has some. */
export const STATE = 'state'

/** What a function of the app that answers a route is given of the request. */
export const givenTo = (hooks: boolean): string => (hooks ? `asked, ${STATE}.locals` : 'asked')

/** The parameters of a function that answers a route. */
export const takenBy = (hooks: boolean, request = 'request'): string =>
  `asked: Asked, ${hooks ? `${STATE}: Passed, ` : ''}${request}: Request`

/** Whether the code asks for the id of its request, or for that of its route. */
export const asksFor = (code: string): { id: boolean; route: boolean } => ({
  id: /\b_ctx\.id\b/.test(code),
  route: /\b_ctx\.route\b/.test(code),
})

const NONE = 'None<Answer>()'

/** `calls`: a line for each route with an answer of its own. `limit`: ends a hook that takes too long. */
export function calledCode({
  hooks,
  calls,
  asks,
  ids,
  uses,
  limit,
}: {
  hooks: readonly string[]
  calls: string
  asks: { id: boolean; route: boolean }
  ids: readonly string[]
  uses: string
  limit: string
}): string {
  const [first, ...others] = hooks
  const own = [
    ...(asks.id ? [`asked.id = requestId(${text(REQUEST_ID_HEADER)})`] : []),
    ...(asks.route ? ['asked.route = ROUTE_IDS[route]'] : []),
  ]
  const before = own.length ? ['var asked = sent', ...own] : []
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
  if (!first)
    return `${list}${about}${answers('called', `${given}: Asked, request: Request`, before)}`
  const next = others.map(
    (hook) => `    if state.answer.isSome() { return Ok(state) }
    match ${hook}(asked, state.locals) {
        Ok(next) { state = Passed { answer: next.answer, locals: next.locals, given: givenAfter(state.given, next.given) } }
        Err(reason) { return Err(thrownAfter(reason, state.given)) }
    }
`,
  )
  return `${list}/// What the hooks of the app do before the code of a route.
private fn before(asked: Asked) -> Result<Passed> uses ${uses} {
${limit ? `    ${limit}\n` : ''}    ${next.length ? 'var' : 'let'} state = ${first}(asked, NO_LOCALS)?
${next.join('')}    return Ok(state)
}

${answers('answered', takenBy(true), [])}

${about}private fn called(route: Int, ${given}: Asked, request: Request) -> Result<Option<Answer>> uses ${uses} {
${before.map((line) => `    ${line}\n`).join('')}    let state = before(asked)?
    match state.answer { Some(early) { return Ok(Some(madeFor(early, state.given))) } None { } }
    match answered(route, asked, state, request) {
        Ok(one) { match one { Some(answer) { return Ok(Some(madeFor(answer, state.given))) } None { return Ok(${NONE}) } } }
        Err(reason) { return Err(thrownAfter(reason, state.given)) }
    }
}`
}
