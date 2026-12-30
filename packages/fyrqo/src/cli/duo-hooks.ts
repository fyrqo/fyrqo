/** What the main of a server in Duoryn does around the code of its routes: the hooks of the app, and `ctx.requestId`. */
import {
  type AfterHook,
  asksSite,
  type EndpointInput,
  HALF,
  type HookList,
  type MethodHooks,
  type RouteHooks,
  type ServerHooks,
  text,
} from '#compiler/duoryn'
import { inLanguage } from './duo-locale.ts'
import { idCode, type Notes } from './duo-notes.ts'

/** The parameter for what the hooks have left, of the functions that answer a route in an app that has some. */
export const STATE = 'state'
/** What a page gets where no hook has run. */
export const NOTHING_PASSED =
  'Passed { answer: None<Answer>(), locals: NO_LOCALS, given: nothingGiven() }'

/** The file with the hooks of an app, and which it has. */
export interface AppHooks {
  readonly file: string
  readonly lists: readonly HookList[]
  /** They stand in `route({ before, after })` of this method. */
  readonly method?: string | undefined
}

/** The hooks of the layouts and files of routes, by the place of the route in the program. */
export type HooksByRoute = ReadonlyMap<number, RouteHooks>

/** What a function of the app that answers a route is given of the request. */
export const givenTo = (hooks: boolean): string => (hooks ? `asked, ${STATE}.locals` : 'asked')

/** The parameters of a function that answers a route. */
export const takenBy = (hooks: boolean, request = 'request'): string =>
  `asked: Asked, ${hooks ? `${STATE}: Passed, ` : ''}${request}: Request`

/** Whether the code asks for the id of its request, for that of its route, or for the host that it was sent to. */
export const asksFor = (
  code: string,
): { id: boolean; route: boolean; site: boolean; body: boolean } => ({
  body: code.includes('askedBody('),
  id: /\b_ctx\.id\b/.test(code),
  route: /\b_ctx\.route\b/.test(code),
  site: asksSite(code),
})

const NONE = 'None<Answer>()'

/** The state behind the hooks of a method. Its `given` is what these have set. */
const INNER = 'inner'

/** Variables of the hooks of a method in the function that runs it, and what comes before and after its own call. */
export function innerCode(
  { before, after, needed }: MethodHooks,
  taken: (input: EndpointInput) => string,
): { first: string[]; locals: string; answer: (call: string) => string[] } {
  const passed = `Passed { answer: ${NONE}, locals: ${STATE}.locals, given: nothingGiven() }`
  const steps = before.map(({ name, inputs }) => {
    const given = ['asked', `${INNER}.locals`, ...inputs.map(taken)].join(', ')
    return `if ${INNER}.answer.isNone() { match ${name}(${given}) { Ok(next) { ${INNER} = Passed { answer: next.answer, locals: next.locals, given: givenAfter(${INNER}.given, next.given) } } Err(reason) { return Err(thrownAfter(reason, ${INNER}.given)) } } }`
  })
  const lacks = needed.map((field) => `${INNER}.locals.${field}.isNone()`).join(' || ')
  const locals = `${INNER}.locals`
  return {
    first: [
      `${before.length ? 'var' : 'let'} ${INNER} = ${passed}`,
      ...steps,
      ...(lacks ? [`if ${lacks} { return Err(${text(HALF)}) }`] : []),
    ],
    locals,
    answer: (call) => [
      `var answer = match ${INNER}.answer { Some(early) { early } None { match ${call} { Ok(own) { own } Err(reason) { return Err(thrownAfter(reason, ${INNER}.given)) } } } }`,
      ...[...after].reverse().map((hook) => {
        const next = `${hook.name}(asked, ${locals}, answer)`
        return `answer = ${next}${hook.throws ? '?' : ''}`
      }),
      // What stands on the context comes to the answer once all of them have run.
      `answer = madeFor(answer, givenAfter(${STATE}.given, ${INNER}.given))`,
    ],
  }
}

/** The functions that get the answer of a route. */
export const lastOf = (
  { handled, after }: ServerHooks,
  routes: HooksByRoute = new Map(),
): AfterHook[] => [
  ...after,
  ...(handled ? [handled] : []),
  ...[...routes.values()].flatMap((own) => own.after),
]

/** A function that is written once for all routes with the same hooks. */
function groupsOf<T>(
  routes: HooksByRoute,
  name: string,
  of: (own: RouteHooks) => readonly T[],
): { calls: Map<number, string>; all: { name: string; hooks: readonly T[] }[] } {
  const calls = new Map<number, string>()
  const known = new Map<string, { name: string; hooks: readonly T[] }>()
  for (const [route, own] of routes) {
    const hooks = of(own)
    if (!hooks.length) continue
    const key = JSON.stringify(hooks)
    const group = known.get(key) ?? { name: `${name}_${known.size}`, hooks }
    known.set(key, group)
    calls.set(route, group.name)
  }
  return { calls, all: [...known.values()] }
}

/** `match route` with a value for some routes. */
const perRoute = (values: ReadonlyMap<number, string>, other: string): string =>
  values.size
    ? `match route { ${[...values].map(([route, value]) => `${route} { ${value} }`).join(' ')} else { ${other} } }`
    : other

/** The code that lets the `after` hooks change an answer, the last of them first, and then `handle` around them. */
function leavingCode(
  { after, handled, needed }: ServerHooks,
  routes: HooksByRoute,
  uses: string,
  limit: string,
  spoken: boolean,
): string {
  const call = (name: string): string => `${name}(asked, ${STATE}.locals, answer)`
  const own = groupsOf(routes, 'left', (hooks) => hooks.after)
  const ownCode = own.all.map(({ name, hooks }) => {
    const calls = [...hooks]
      .reverse()
      .map((hook) => `    answer = ${call(hook.name)}${hook.throws ? '?' : ''}\n`)
    return `private fn ${name}(asked: Asked, ${STATE}: Passed, sent: Answer) -> Result<Answer> uses ${uses} {\n    var answer = sent\n${calls.join('')}    return Ok(answer)\n}\n\n`
  })
  const inRoute = perRoute(
    new Map([...own.calls].map(([route, name]) => [route, `${name}(asked, ${STATE}, answer)`])),
    'Ok(answer)',
  )
  // Those of a route go first, and what one of them throws counts as if one of the app's did.
  const steps = [
    ...(own.all.length ? [{ code: inRoute, throws: true }] : []),
    ...[...after].reverse().map(({ name, throws }) => ({ code: call(name), throws })),
  ]
  /** Its line. `failed`: what follows on an error that the JavaScript can't answer once more. */
  const line = ({ code, throws }: { code: string; throws: boolean }, failed: string): string =>
    throws
      ? `match (${code}) { Ok(next) { answer = next } Err(reason) { if !isOnce(route, asked.method) { return None<Answer>() }; ${failed} } }`
      : `answer = ${code}`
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
    ...(spoken ? [`answer = ${inLanguage('answer')}`] : []),
    ...(spoken && handled ? ['let led = leadsTo(answer)'] : []),
    ...(handled
      ? [
          line(
            { code: call(handled.name), throws: handled.throws },
            'return Some(thrown(route, reason))',
          ),
          ...(spoken
            ? [`if leadsTo(answer) != led { answer = ${inLanguage('answer', true)} }`]
            : []),
        ]
      : []),
  ]
  // They run after the route has done its work, so what they need is looked for before that.
  const all = (fields: readonly string[]): string =>
    fields.map((field) => `${STATE}.locals.${field}.isSome()`).join(' && ') || 'true'
  const ownNeeds = new Map(
    [...routes].flatMap(([route, { needed: fields }]) =>
      fields.length ? [[route, all([...new Set([...needed, ...fields])])] as const] : [],
    ),
  )
  const has = perRoute(ownNeeds, all(needed))
  return `/// Whether the hooks have left all that those after a route read. In JavaScript the rest is undefined.
private fn hasAll(route: Int, ${STATE}: Passed) -> Bool { return ${has} }

${ownCode.join('')}/// The answer of a route as the hooks after it let it go out, or none where one failed and the JavaScript may do it all again.
private fn leaving(route: Int, asked: Asked, ${STATE}: Passed, sent: Answer) -> Option<Answer> uses ${uses} {
${limit ? `    ${limit}\n` : ''}    var answer = sent
${lines.map((line) => `    ${line}\n`).join('')}    return Some(answer)
}`
}

/** The code that runs before that of a route: the app's hooks, then what its layouts and its own file ask. `leaves`: some run after it. */
function beforeCode(
  { handle, before }: ServerHooks,
  routes: HooksByRoute,
  leaves: boolean,
  uses: string,
  limit: (hooks: readonly string[]) => string,
): string {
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
  // What a guard says to those that it does not let in, or an error of it, is the JavaScript's to tell.
  const step = ({
    name,
    guard,
  }: RouteHooks['before'][number]): string => `    if state.answer.isSome() { return Ok(state) }
    match ${name}(asked, state.locals) {
        Ok(next) { state = Passed { answer: next.answer, locals: next.locals, given: givenAfter(state.given, next.given) } }
        ${guard ? `Err(_reason) { return Err(${text(HALF)}) }` : `Err(reason) ${thrown}`}
    }
`
  const steps = before.map((name) => step({ name, guard: false }))
  const asking = groupsOf(routes, 'asks', (of) => of.before)
  const ownCode = asking.all.map(
    ({ name, hooks: all }) => `/// What layouts and a route ask before its code.
private fn ${name}(${leaves ? 'route: Int, ' : ''}asked: Asked, sent: Passed) -> Result<Passed> uses ${uses} {
    var state = sent
${all.map(step).join('')}    return Ok(state)
}

`,
  )
  const inRoute = perRoute(
    new Map(
      [...asking.calls].map(([i, name]) => [i, `${name}(${leaves ? 'route, ' : ''}asked, state)`]),
    ),
    'Ok(state)',
  )
  const guarded = new Map(
    [...routes].flatMap(([i, of]) =>
      of.before.some(({ guard }) => guard) ? [[i, 'true'] as const] : [],
    ),
  )
  // A guard may go by what nobody sees it read, so an answer behind one is the visitor's own when they may be known.
  const known = guarded.size
    ? `    if ${perRoute(guarded, 'false').replace(/^match/, '(match')}) && (requestHeaders("cookie").len > 0 || requestHeaders("authorization").len > 0) { state.given.own = true }\n`
    : ''
  const most = limit([
    ...before,
    ...(handle ? [handle] : []),
    ...asking.all.flatMap(({ hooks: all }) => all.map(({ name }) => name)),
  ])
  return `${ownCode.join('')}/// What the hooks of the app do before the code of a route.
private fn before(${leaves || routes.size ? 'route: Int, ' : ''}asked: Asked${handle ? ', begun: Passed' : ''}) -> Result<Passed> uses ${uses} {
${most ? `    ${most}\n` : ''}    ${steps.length || known ? 'var' : 'let'} state = ${handle ? 'begun' : NOTHING_PASSED}
${known}${steps.join('')}${asking.all.length ? `    if state.answer.isSome() { return Ok(state) }\n    return ${inRoute}` : '    return Ok(state)'}
}`
}

/** `calls`: a line for each route with an answer of its own. `limit`: ends hooks that take too long. */
export function calledCode({
  hooks,
  routes,
  calls,
  asks,
  ids,
  uses,
  spoken,
  noted,
  shared,
  limit,
}: {
  hooks: ServerHooks
  routes: HooksByRoute
  calls: string
  asks: { id: boolean; route: boolean; body: boolean }
  ids: readonly string[]
  uses: string
  /** The app has languages. */
  spoken: boolean
  /** What the program notes of a request. */
  noted: Notes | undefined
  /** Some address has a page and an endpoint. */
  shared: boolean
  limit: (hooks: readonly string[]) => string
}): string {
  const own = [
    ...(asks.id ? [`asked.id = ${idCode(noted)}`] : []),
    ...(asks.route ? ['asked.route = ROUTE_IDS[route]'] : []),
    ...(asks.body ? ['asked.body = request.body'] : []),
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
  if (!hooks.locals)
    return `${list}${about}${answers('called', `${given}: Asked, request: Request`, first)}`
  const { handle } = hooks
  const leaves = lastOf(hooks, routes).length > 0
  const byRoute = leaves || routes.size > 0
  // With `handle` the answer is in the language of the request before that sees it, else at the end.
  const inside = spoken && handle !== undefined
  // The hooks after a route see what `Accept` has decided.
  const keyed = (answer: string): string =>
    shared ? `negotiated(route, asked.method, ${answer})` : answer
  const out = (made: string): string => {
    const answer = keyed(made)
    return leaves
      ? `match leaving(route, asked, ${STATE}, ${answer}) { Some(last) { return Ok(Some(last)) } None { return Err(${text(HALF)}) } }`
      : `return Ok(Some(${inside ? inLanguage(answer) : answer}))`
  }
  const failed = leaves
    ? `let why = thrownAfter(reason, ${STATE}.given)
            match failed(route, why) { Some(answer) { ${out('answer')} } None { return Err(why) } }`
    : `return Err(thrownAfter(reason, ${STATE}.given))`
  // It runs around all of them, so its own answer passes none. After an error of it the JavaScript does all of it.
  const begun = handle
    ? `    var begun = ${NOTHING_PASSED}
    match ${handle}(asked, NO_LOCALS) { Ok(next) { begun = next } Err(_reason) { return Ok(${NONE}) } }
    match begun.answer { Some(early) { return Ok(Some(${inside ? inLanguage('madeFor(early, begun.given)', true) : 'madeFor(early, begun.given)'})) } None { } }
`
    : ''
  return `${list}${beforeCode(hooks, routes, leaves, uses, limit)}

${leaves ? `${leavingCode(hooks, routes, uses, limit(lastOf(hooks, routes).map(({ name }) => name)), inside)}\n\n` : ''}${answers('answered', takenBy(true), [])}

${about}private fn called(route: Int, ${given}: Asked, request: Request) -> Result<Option<Answer>> uses ${uses} {
${first.map((line) => `    ${line}\n`).join('')}${begun}    let ${STATE} = before(${byRoute ? 'route, ' : ''}asked${handle ? ', begun' : ''})?
${leaves ? `    if !hasAll(route, ${STATE}) { return Ok(${NONE}) }\n` : ''}    match ${STATE}.answer { Some(early) { ${out(`madeFor(early, ${STATE}.given)`)} } None { } }
    match answered(route, asked, ${STATE}, request) {
        Ok(one) { match one { Some(answer) { ${out('answer')} } None { return Ok(${NONE}) } } }
        Err(reason) {
            ${failed}
        }
    }
}`
}
