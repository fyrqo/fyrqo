/** The statements of the form as Duoryn. */

import { type Failure, held, type Step, type Value } from '../targets/form.ts'
import {
  ERROR,
  holdsFunction,
  listOf,
  missing,
  mix,
  NEVER,
  nothing,
  present,
  same,
  type Type,
  typeText,
} from '../targets/types.ts'
import { sentHeaderSet } from './after.ts'
import { whether } from './blank.ts'
import { boundCall } from './bound.ts'
import { lifted } from './calls.ts'
import { type Code, type Loop, NOTHING, type Out, type Tried, unread } from './code.ts'
import { callsIn } from './deeds.ts'
import { AWAY, HALF } from './errors.ts'
import { failure } from './failures.ts'
import { asWritten } from './fields.ts'
import { localSet } from './hooks.ts'
import { iterated } from './items.ts'
import { change, keyValues } from './keyed.ts'
import { nameIn, text } from './names.ts'
import { originOf } from './origin.ts'
import { eachTogether, keptOutside } from './outside.ts'
import { dropPart, setPart } from './parts.ts'
import type { Printer } from './print.ts'
import { hasNames } from './record-types.ts'
import { cookieSet, headerSet } from './request.ts'
import { DUORYN } from './rules.ts'
import { sessionSet } from './session.ts'
import { math } from './sums.ts'
import { unset } from './unset.ts'
import { equals, type Of, truth } from './values.ts'
import { loopIn, named } from './views.ts'
import { wholeNumber, wholeSum } from './whole.ts'

/** One more level to the right. No text has a line break in the code. */
export const indent = (code: string): string => code.replace(/^(?=.)/gm, '    ')

/** Statements in braces. */
export const braces = (lines: readonly string[]): string =>
  lines.length === 0 ? '{ }' : `{\n${lines.map(indent).join('\n')}\n}`

const block = (p: Printer, steps: readonly Step[]): string =>
  braces(p.scoped(() => statements(p, steps)))

/** The statements up to the one that nothing comes after. */
export function statements(p: Printer, steps: readonly Step[]): string[] {
  const out: string[] = []
  for (const step of steps) {
    out.push(...statement(p, step))
    if (ends([step], p.over)) break
  }
  return out
}

/** Whether nothing comes after these. `over`: the choices that are known to have nothing behind them. */
export function ends(steps: readonly Step[], over?: ReadonlySet<Step>): boolean {
  return steps.some((step) => {
    if (over?.has(step)) return true
    switch (step.op) {
      case 'return':
      case 'throw':
      case 'lost':
      case 'stop':
      case 'next':
        return true
      case 'while':
        return step.test.op === 'boolean' && step.test.value && !stops(step, step.label)
      case 'try':
        return ends(step.steps, over) && step.caught !== undefined && ends(step.caught.steps, over)
      case 'block':
      case 'group':
        return ends(step.steps, over)
      case 'if':
        return ends(step.then, over) && step.otherwise !== undefined && ends(step.otherwise, over)
      case 'switch':
        return (
          step.cases.some(({ test }) => !test) &&
          step.cases.every(
            ({ steps }, i) =>
              ends(steps, over) || (steps.length === 0 && i < step.cases.length - 1),
          )
        )
      default:
        return false
    }
  })
}

/** Whether a `break` in `steps` ends the loop with this label. */
function stops(steps: unknown, label: string | undefined): boolean {
  if (label === undefined || typeof steps !== 'object' || steps === null) return false
  if (Reflect.get(steps, 'op') === 'stop' && Reflect.get(steps, 'label') === label) return true
  return Object.values(steps).some((step) => stops(step, label))
}

/** Refuses the side of a test that begins with what has no form, so that `sides` knows of it. */
function begins([first]: readonly Step[]): void {
  if (first?.op === 'lost') throw first.error
  if (first?.op === 'group' || first?.op === 'block') begins(first.steps)
}

function statement(p: Printer, step: Step): string[] {
  if ('at' in step) p.here = step.at
  switch (step.op) {
    case 'let':
      return declared(p, step)
    case 'keep': {
      const each = eachTogether(p, step)
      if (each) return each
      const says = step.says === undefined ? undefined : p.around.types.at(step.says)
      const gives = p.value(step.value, says)
      const isNone = says?.is === 'maybe' && gives.type.is === 'nothing'
      const value: Code = isNone ? { code: p.fit(gives, says), type: says, made: true } : gives
      return kept(p, step.name, value)
    }
    case 'group':
      return statements(p, step.steps)
    case 'block':
      // Every name in a function is another one, so the block needs no braces.
      return p.scoped(() => statements(p, step.steps))
    case 'set':
      return set(p, step)
    case 'give':
      return localSet(p, step)
    case 'drop':
      return dropPart(p, step)
    case 'enter':
      return change(p, step)
    case 'do':
      if (step.value.op === 'setCookie') return cookieSet(p, step.value)
      if (step.value.op === 'setSession') return sessionSet(p, step.value)
      if (step.value.op === 'setHeader') return headerSet(p, step.value)
      if (step.value.op === 'sentHeader') return sentHeaderSet(p, step.value)
      if (step.value.op === 'bound') return [`let _ = ${boundCall(p, step.value)}`]
      return step.value.op === 'undefined' ? [] : [`let _ = ${p.value(step.value).code}`]
    case 'if': {
      const test = p.test(step.test)
      const { done } = p
      const both = [step.then, step.otherwise ?? []]
      const [then, otherwise] = p.sides(
        both.map((steps) => () => {
          begins(steps)
          const code = block(p, steps)
          const left = ends(steps, p.over)
          // Nothing after it runs when it leaves the function.
          return { code, left, done: p.done && (p.loops.length > 0 || !left) }
        }),
        (lines) => ({ code: braces(lines), left: true, done }),
      )
      p.done = done || then?.done === true || otherwise?.done === true
      if (then?.left && otherwise?.left) p.over.add(step)
      return [`if ${test} ${then?.code}${step.otherwise?.length ? ` else ${otherwise?.code}` : ''}`]
    }
    case 'loop':
      p.repeats(step)
      return step.view ? loopIn(p, step, step.view) : loopOver(p, step)
    case 'view':
      return [...named(p, step.view, step.at)]
    case 'while':
      p.repeats(step)
      return repeat(p, step)
    case 'stop':
    case 'next':
      return leave(p, step)
    case 'switch':
      return select(p, step)
    case 'leave':
      return p.refuse(DUORYN.switchFalls())
    case 'lost':
      return p.lost(step.error)
    case 'return':
      return returned(p, step)
    case 'throw': {
      // What an endpoint throws is none of its answers: its `cache` and the hooks of its method are not for that.
      const isAnswer = p.loops.length === 0 && p.gives?.is !== 'answer'
      const answer = isAnswer ? redirected(p, step.error, step.at) : undefined
      if (p.gives?.is === 'leaving' && !answer && !p.tries) p.refuse(DUORYN.afterThrows())
      return answer ? [p.returned(answer, true)] : p.thrown(failure(p, step.error))
    }
    case 'try':
      return attempt(p, step)
    case 'exit':
    case 'rust':
      return p.refuse(DUORYN.unfinished())
  }
}

/* ------------------------------------------------------------ loops */

/** A loop over what `code` gives. What leaves a loop may not stand in the first line of another one. */
export function over(
  p: Printer,
  item: string,
  code: string,
  leaves: boolean,
  body: string,
): string {
  if (!leaves) return `for ${item} in ${code} ${body}`
  const all = p.fresh('list')
  return `let ${all} = ${code}\nfor ${item} in ${all} ${body}`
}

/** `for (const item of list)`, and `list.forEach((item, index) => …)`. */
function loopOver(p: Printer, step: Extract<Step, { op: 'loop' }>): string[] {
  const { takes, helpers } = step
  const before = p.leaves
  const from_ = p.value(step.over)
  const isNamed = /^(keyed|search|headers)$/.test(from_.type.is)
  // `map.forEach((value, key) => …)` counts nothing: each turn has the value and its key.
  const pairs = isNamed && helpers.index !== undefined ? keyValues(p, from_) : undefined
  const list = pairs?.list ?? iterated(p, from_)
  const leaves = p.leaves > before
  const item = p.fresh(nameIn(takes, helpers.item, 'item'))
  const index =
    helpers.index === undefined ? undefined : p.fresh(nameIn(takes, helpers.index, 'at'))
  const loop: Loop = { label: step.label, callback: helpers.index !== undefined }
  const lines = p.scoped(() => {
    const type = list.type.is === 'list' ? list.type.of : NEVER
    const one: Code = { code: item, type, ...originOf(list), blank: list.blank }
    p.hold(helpers.item, pairs ? pairs.value(one) : one)
    if (helpers.index && index) p.hold(helpers.index, pairs ? pairs.key(one) : wholeNumber(index))
    return p.within(loop, () => [...statements(p, takes), ...statements(p, step.steps)])
  })
  const counts = !pairs && index !== undefined && p.read.has(helpers.index ?? '')
  // The turn is counted at its begin, as a `return` may end it anywhere.
  const all = counts ? [`${index} += 1`, ...lines] : lines
  const code = over(p, item, list.code, leaves, braces(all))
  return looped(p, loop, counts ? [`var ${index} = (-1)`, code] : [code])
}

function repeat(p: Printer, step: Extract<Step, { op: 'while' }>): string[] {
  const update = (): string[] => p.scoped(() => statements(p, step.update))
  const loop: Loop = { label: step.label, update }
  const code = p.within(loop, () => {
    const before = p.leaves
    const test = p.test(step.test)
    const leaves = p.leaves > before
    const turn = p.scoped(() => statements(p, step.steps))
    const lines = ends(step.steps, p.over) ? turn : [...turn, ...update()]
    // What leaves the test has to stand in the loop.
    return leaves
      ? `while true ${braces([`if !${test} { break }`, ...lines])}`
      : `while ${test} ${braces(lines)}`
  })
  return looped(p, loop, [code])
}

/** What follows a loop that an error may have ended: the loop or the `try` around it ends as well. */
export const passed = ({ passes }: Loop): string[] =>
  passes ? [`if ${passes.error}.isSome() { break }`] : []

/** The `lines` of a loop, and behind them what goes on where the code in it wants to go. */
export function looped(p: Printer, loop: Loop, lines: readonly string[]): string[] {
  const { exit, outs } = loop.ways ?? { exit: '', outs: [] }
  return [
    ...(outs.length ? [`var ${exit} = 0`] : []),
    ...lines,
    ...passed(loop),
    ...goingTo(p, exit, outs),
  ]
}

const goingTo = (p: Printer, exit: string, outs: readonly Out[]): string[] =>
  outs.map((out, i) => `if ${exit} == ${i + 1} ${braces(leave(p, out))}`)

/** `break` or `continue`, which may stand in a `try` or in another loop inside of its loop. */
function leave(p: Printer, out: Out): string[] {
  const inner = p.loops.at(-1)
  if (!inner || !p.loops.some(({ label }) => label === out.label))
    return p.refuse(DUORYN.callbackReturn())
  if (inner.tried || inner.label !== out.label) {
    if (!inner.tried) inner.ways ??= { exit: p.fresh('exit'), outs: [] }
    const { exit, outs } = inner.tried ?? inner.ways ?? { exit: '', outs: [] }
    let at = outs.findIndex(({ op, label }) => op === out.op && label === out.label)
    if (at < 0) at = outs.push(out) - 1
    return [`${exit} = ${at + 1}`, 'break']
  }
  return out.op === 'stop' ? ['break'] : [...(inner.update?.() ?? []), 'continue']
}

/** Whether what the function gives may be an answer: that of an endpoint or a hook. */
const answers = ({ gives }: Printer): boolean =>
  /^(answer|acted|passed|leaving)$/.test(gives?.is ?? '')

/** `redirect(to, status)` where an endpoint returns it, or throws it and nothing catches it. */
function redirected(p: Printer, error: Failure, at: number): Value | undefined {
  if (error.is !== 'redirect' || !answers(p)) return undefined
  const { to: value, status } = error
  return { op: 'answer', as: 'redirect', value, status, headers: [], at }
}

/** Whether a value is `error(…)` or `redirect(…)`, at least on one side of a condition. */
const mayBeError = (value: Value): boolean =>
  value.op === 'error' ||
  (value.op === 'choice' && (mayBeError(value.then) || mayBeError(value.otherwise)))

function returned(p: Printer, step: Extract<Step, { op: 'return' }>): string[] {
  const { value, ending } = step
  // An error is no value, but each side can leave on its own.
  if (value?.op === 'choice' && mayBeError(value)) {
    const side = (of: Value): Step[] => [{ ...step, value: of }]
    const [then, otherwise] = [side(value.then), side(value.otherwise)]
    return statements(p, [{ op: 'if', test: value.test, then, otherwise }])
  }
  const answer = value?.op === 'error' ? redirected(p, value.error, value.at) : undefined
  if (answer) return [p.returned(answer)]
  // An endpoint may answer with an error that it does not throw. A `try` around it does not get that one.
  if (value?.op === 'error' && p.gives?.is === 'leaving')
    return p.refuse(DUORYN.afterThrows(), value.at)
  if (value?.op === 'error' && answers(p))
    return p.tries ? p.refuse(DUORYN.errorValue()) : p.thrown(failure(p, value.error))
  if (ending.from !== 'body') return [p.returned(value)]
  // The callback of `forEach`, whose value nobody takes.
  if (!p.loops.some(({ label }) => label === ending.label)) p.refuse(DUORYN.callbackReturn())
  const before = value.op === 'undefined' ? [] : unread(p.value(value).code)
  return [...before, ...leave(p, { op: 'next', label: ending.label })]
}

/** `try` and `catch`: a loop that runs once, which an error ends. */
function attempt(p: Printer, step: Extract<Step, { op: 'try' }>): string[] {
  const { caught } = step
  if (!caught || step.finally) return p.refuse(DUORYN.finally())
  const tried: Tried = { error: p.fresh('error'), exit: p.fresh('exit'), outs: [], thrown: false }
  const { leaves, risks } = p
  const lines = p.scoped(() => p.within({ tried }, () => statements(p, step.steps)))
  p.leaves = leaves
  p.risks = risks
  const always = ends(step.steps, p.over)
  if (!tried.thrown && tried.outs.length === 0)
    return always && !ends(caught.steps, p.over) ? [`if true ${braces(lines)}`] : lines
  const handled = p.scoped(() => {
    const code = p.js('js_sure', tried.error)
    p.hold(step.helpers.error, { code, type: ERROR })
    // That is no error of the app: it leaves this `catch` and all others.
    const half = p.around.halves ? [`if ${code} == ${text(HALF)} ${braces(p.thrown(code))}`] : []
    // JavaScript would have the answer of a redirect here.
    const away = [...callsIn(step.steps)].some((to) => p.around.leads(to))
    if (away) p.cuts()
    const led = away ? [`if ${code}.startsWith(${text(AWAY)}) ${braces(p.thrown(text(HALF)))}`] : []
    return [...half, ...led, ...statements(p, caught.takes), ...statements(p, caught.steps)]
  })
  const after = !tried.thrown
    ? []
    : always
      ? handled
      : [`if ${tried.error}.isSome() ${braces(handled)}`]
  return [
    ...(tried.thrown ? [`var ${tried.error} = None<Text>()`] : []),
    ...(tried.outs.length ? [`var ${tried.exit} = 0`] : []),
    `while true ${braces([...lines, ...(always ? [] : ['break'])])}`,
    ...goingTo(p, tried.exit, tried.outs),
    ...after,
  ]
}

/** Works `value` out now, for what asks for `name` later. */
function kept(p: Printer, name: string, value: Code): string[] {
  const made = p.fresh('part')
  p.hold(name, value.whole ? wholeNumber(made) : { ...value, code: made })
  return [`let ${made} = ${value.whole ?? value.code}`]
}

function declared(
  p: Printer,
  { place, changes, value, at, accessor }: Extract<Step, { op: 'let' }>,
): string[] {
  if (accessor) {
    p.hold(place.name, p.value(value))
    return p.units(place.name)
  }
  // `Array.from({ length: 3 }, (_, i) => i)`: TypeScript does not know that `_` is nothing.
  if (!changes && value.op === 'helper' && p.value(value).type.is === 'nothing') {
    p.hold(place.name, p.value(value))
    return []
  }
  // A name that is not in the file (`respell.ts`).
  if (at < 0) return kept(p, place.name, p.value(value))
  const is = p.around.types.at(at) ?? p.refuse(DUORYN.unfinished(), at)
  const known = changes ? is : asWritten(is, value)
  const isRest = value.op === 'function' && value.rests && known.is === 'function'
  const says = isRest ? (known.rests ?? known) : known
  const from = value.op === 'claimed' && value.value.op === 'received' ? value.value : value
  const lines = changes ? undefined : keptOutside(p, place.name, from, says)
  if (lines) return lines
  const isEmpty = value.op === 'null' || value.op === 'undefined'
  const isComponent =
    says.is === 'unclear' || (says.is === 'maybe' && present(says).is === 'function')
  if (!changes && isComponent && isEmpty) {
    // `signal<typeof Dialog | null>(null)`: nothing changes it before the page is there.
    p.hold(place.name, { code: NOTHING, type: nothing(value.op) })
    return []
  }
  if (changes && says.is === 'unclear' && value.op === 'undefined') {
    p.unusable(place.name, says, at)
    return []
  }
  // `unknown` to TypeScript, and an error here.
  if (value.op !== 'caught' && !(value.op === 'helper' && p.held(value.name).type.is === 'error'))
    p.typed(says, at)
  const word = changes ? 'var' : 'let'
  // `let row: Row | null`: TypeScript lets nobody read it before it has a value.
  if (value.op === 'undefined' && missing(says) === 'null')
    return declared(p, { op: 'let', place, changes, value: { op: 'null' }, at })
  if (value.op === 'undefined' && !missing(says)) {
    const code = unset(p, says)
    return [`${word} ${p.declare(place.name, says)} = ${code}`]
  }
  const given =
    value.op === 'function' && !changes
      ? lifted(p, value, says, {
          name: place.name,
          aside: (error) => p.aside(place.name, error),
        })
      : p.value(value, says)
  const code = isPlace(value) ? sureOf(p, given, says) : given
  const isError = code.type.is === 'error' && !missing(says)
  // Of what the request itself has, and of what was caught, the variable is another name.
  if ((code.live || (isError && /^(caught|helper)$/.test(value.op))) && !changes) {
    p.hold(place.name, code)
    return []
  }
  if ((isError || code.type.is === 'received') && !changes) {
    // One of several answers, whose type TypeScript has as that of any.
    const own = p.fresh(place.name)
    p.hold(place.name, { ...code, code: own })
    return [`let ${own} = ${code.code}`]
  }
  const held = value.op === 'helper' || value.op === 'position'
  if (held && !changes && same(code.type, says)) {
    p.hold(place.name, code)
    return p.units(place.name)
  }
  const type = inferred(says, code.type) ? placed(code.type, says) : says
  const counts = p.counter(place.name, type, code)
  if (counts) return [`${word} ${counts}`]
  const fitted = p.fitted(code, type)
  if (type.is === 'function' && type.closed) {
    p.hold(place.name, fitted)
    return []
  }
  // Nothing else tells Duoryn the type of a function.
  const written = holdsFunction(type) ? `: ${p.typed(type)}` : ''
  const line = `${word} ${p.declare(place.name, type, fitted)}${written} = ${fitted.code}`
  return [line, ...p.units(place.name)]
}

/** Whether it is an item that a pattern such as `[name, value]` takes out of a list. */
const isPlace = (value: Value): boolean =>
  value.op === 'field' && value.of.op === 'helper' && /^\d+$/.test(value.name)

/** `code`, which TypeScript has as `says`: it knows how long a tuple is. The JavaScript answers where it is not so. */
const sureOf = (p: Printer, code: Code, says: Type): Code =>
  code.type.is === 'maybe' && !missing(says)
    ? { ...code, code: p.cut(p.js('js_local', p.maybe(code).code)), type: present(code.type) }
    : code

/**
 * Whether `says` is `has` with the fields in another order, or without some of them. A constant is the object as it was
 * made either way: TypeScript has the fields of a type that nobody wrote in an order of its own.
 */
function inferred(says: Type, has: Type): boolean {
  if (says.is === 'record') return has.is === 'record' && hasNames(has, says)
  // What an expression found is a list of texts to TypeScript, also where it can be without a group.
  if (says.is === 'list' && has.is === 'record') return has.tuple === true
  if (says.is === 'list') return has.is === 'list' && inferred(says.of, has.of)
  return (
    says.is === 'maybe' &&
    has.is === 'maybe' &&
    says.empty === has.empty &&
    inferred(says.of, has.of)
  )
}

/** `has` with the places that are always there in `says`. */
function placed(has: Type, says: Type): Type {
  if (has.is === 'list' && says.is === 'list') return listOf(placed(has.of, says.of), says.places)
  return has.is === 'maybe' && says.is === 'maybe' ? { ...has, of: placed(has.of, says.of) } : has
}

/** The next value of a variable that is always a whole number. */
function counted(p: Printer, step: Extract<Step, { op: 'set' }>, held: Code): string {
  const value = p.value(step.value)
  const { operator } = step
  const next = operator ? wholeSum(operator === '-' ? '-' : '+', held, value) : value
  return next?.whole ?? p.refuse(DUORYN.unfinished(), step.at)
}

function set(p: Printer, step: Extract<Step, { op: 'set' }>): string[] {
  const { place, operator, value, at } = step
  if (place.is === 'module' || place.is === 'constant') return p.refuse(DUORYN.state(), at)
  const held = p.held(place.name)
  if (held.whole) return [`${held.whole} = ${counted(p, step, held)}`]
  if (step.key !== undefined) return setPart(p, step, step.key)
  const assign = (code: string): string => `${held.code} = ${code}`
  if (step.adds && held.type.is === 'list') {
    const code = p.fitted(p.value(step.adds, held.type.of), held.type.of)
    p.sets(place.name, code)
    return [`${held.code}.push(${code.code})`]
  }
  const given = (): string => {
    const code = p.fitted(p.value(value, held.type), held.type)
    p.sets(place.name, code)
    return assign(code.code)
  }
  switch (operator) {
    case undefined:
      return [given()]
    case '??':
      if (whether(p, held, 'null').type.is === 'markup')
        return [`if ${held.code} == "" ${braces([given()])}`]
      if (!missing(held.type)) return []
      return [`if ${p.maybe(held).code}.isNone() ${braces([given()])}`]
    case '||':
      return [`if !${truth(p, held)} ${braces([given()])}`]
    case '&&':
      return [`if ${truth(p, held)} ${braces([given()])}`]
    default: {
      const now = p.narrowed(held, at, true)
      // `++` counts, and TypeScript lets it do that with numbers alone.
      const sum = math(p, operator === '++' ? '+' : operator, now, p.value(value))
      return [assign(p.fit(sum, held.type))]
    }
  }
}

/** The cases that share one body, or `undefined` in place of the test of `default`. */
interface Group {
  tests: (Value | undefined)[]
  steps: readonly Step[]
}

/** The steps of a case without the `break` at their end, which may stand in a block. The same ones without any. */
function withoutLeave(steps: readonly Step[], label: string): readonly Step[] {
  const last = steps.at(-1)
  if (last?.op === 'leave' && last.label === label) return steps.slice(0, -1)
  if (last?.op !== 'block') return steps
  const inside = withoutLeave(last.steps, label)
  return inside === last.steps ? steps : [...steps.slice(0, -1), { ...last, steps: inside }]
}

/** The bodies of a `switch`, each with the cases that run it. */
function groupsOf(
  p: Printer,
  { cases, helpers, at }: Extract<Step, { op: 'switch' }>,
): readonly Group[] {
  const groups: Group[] = []
  let tests: Group['tests'] = []
  for (const [i, one] of cases.entries()) {
    tests.push(one.test)
    const last = i === cases.length - 1
    if (one.steps.length === 0 && !last) continue
    const steps = withoutLeave(one.steps, helpers.label)
    if (steps === one.steps && !last && !ends(steps)) p.refuse(DUORYN.switchFalls(), at)
    groups.push({ tests, steps })
    tests = []
  }
  return groups
}

/** A `switch` in which a callback returns, as an `if` in the `else` of the one before. */
function asChoices(p: Printer, step: Extract<Step, { op: 'switch' }>): Step[] {
  const { helpers, value, at } = step
  const groups = groupsOf(p, step)
  const left = held(helpers.value)
  const other = groups.find((group) => group.tests.includes(undefined))
  const choices = groups.reduceRight<readonly Step[]>((otherwise, { tests, steps: then }) => {
    const test = tests
      .flatMap((right): Value[] =>
        right ? [{ op: 'compare', operator: '===', left, right, at }] : [],
      )
      .reduce<Value | undefined>(
        (before, one) =>
          before
            ? { op: 'logical', operator: '||', left: before, right: one, name: helpers.from }
            : one,
        undefined,
      )
    return test ? [{ op: 'if', test, then, otherwise }] : otherwise
  }, other?.steps ?? [])
  return [{ op: 'keep', name: helpers.value, value }, ...choices]
}

/** `switch`, as an `if` for each body. */
function select(p: Printer, step: Extract<Step, { op: 'switch' }>): string[] {
  const groups = groupsOf(p, step)
  const on = p.value(step.value)
  const name = p.fresh('on')
  const out = [`let ${name} = ${on.code}`]
  const branches = groups.flatMap((group) => {
    const given = group.tests.flatMap((test) =>
      test ? [equals(p, { code: name, type: on.type }, p.value(test))] : [],
    )
    // The default runs when no test of any case fits.
    return given.length ? [`if ${given.join(' || ')} ${block(p, group.steps)}`] : []
  })
  const other = groups.find((group) => group.tests.includes(undefined))
  const otherwise = other?.steps.length ? block(p, other.steps) : undefined
  if (branches.length === 0) return [...out, ...(other ? statements(p, other.steps) : [])]
  // In braces of its own: `else if` counts as one more level for the compiler as well.
  const code = branches.reduceRight<string | undefined>(
    (rest, branch) =>
      rest ? `${branch} else ${rest.startsWith('if') ? braces([rest]) : rest}` : branch,
    otherwise,
  )
  return [...out, ...(code ? [code] : [])]
}

/* ------------------------------------------------------------ the body of a callback */

/** Statements, and the value after them. */
interface Tail {
  readonly lines: readonly string[]
  /** `left`: the last statement leaves the function. */
  readonly end: Code | { test: string; yes: Tail; no: Tail } | 'left'
}

/** A function's body where it stands. Each `return` has to be the last thing on its way, as Duoryn has blocks for. */
export function bodyValue(p: Printer, { label, steps, says }: Of<'body'>, want?: Type): Code {
  const fn = says === undefined ? undefined : p.around.types.at(says)
  const like = fn?.is === 'function' ? fn.gives : want
  const tail = p.scoped(() => tailOf(p, label, steps, like))
  const type = typesOf(p, tail)
  const lines = tailCode(p, tail, type)
  const code = p.block(lines.slice(0, -1), lines.at(-1) ?? NOTHING)
  return { code, type, ...originOf(...given(tail)) }
}

/** Whether a `return` in the step gives the value of the body. */
export function returns(step: Step, label: string): boolean {
  switch (step.op) {
    case 'return':
      return step.ending.from === 'body' && step.ending.label === label
    case 'block':
    case 'group':
    case 'loop':
    case 'while':
      return step.steps.some((s) => returns(s, label))
    case 'if':
      return [...step.then, ...(step.otherwise ?? [])].some((s) => returns(s, label))
    case 'try':
      return [...step.steps, ...(step.caught?.steps ?? [])].some((s) => returns(s, label))
    case 'switch':
      return step.cases.some(({ steps }) => steps.some((s) => returns(s, label)))
    default:
      return false
  }
}

/** Whether every `return` of a body can stand where a block ends: none is in a loop or a `try`. */
export const isTree = (label: string, steps: readonly Step[]): boolean =>
  steps.every((step) => {
    if (step.op === 'return' || !returns(step, label)) return true
    if (step.op === 'block' || step.op === 'group') return isTree(label, step.steps)
    if (step.op === 'if') return isTree(label, step.then) && isTree(label, step.otherwise ?? [])
    return step.op === 'switch' && step.cases.every((one) => isTree(label, one.steps))
  })

/** What the ways through a body are written as. */
interface Ways<T> {
  value(value: Value | undefined): T
  choice(test: string, yes: T, no: T): T
  /** Behind statements that leave the function. */
  left(): T
  behind(lines: readonly string[], rest: T): T
  /** How often what follows a choice was written: once for each side that goes on. */
  copies: number
}

/** A body with more choices that go on would grow with each of them. */
const MOST_COPIES = 64

/**
 * All ways through the body of a callback. `after`: what follows these steps. Behind a choice with a `return` it stands on
 * each side that goes on, as Duoryn has no way out of a block but its end.
 */
function waysOf<T>(
  p: Printer,
  label: string,
  steps: readonly Step[],
  ways: Ways<T>,
  after: () => T = () => ways.value(undefined),
): T {
  const lines: string[] = []
  for (const [i, step] of steps.entries()) {
    if (step.op === 'return' && returns(step, label))
      return ways.behind(lines, ways.value(step.value))
    if (!returns(step, label)) {
      lines.push(...statement(p, step))
      if (ends([step], p.over)) return ways.behind(lines, ways.left())
      continue
    }
    const rest = p.later(() => {
      if (++ways.copies > MOST_COPIES) p.refuse(DUORYN.callbackReturn())
      return waysOf(p, label, steps.slice(i + 1), ways, after)
    })
    const inside = (of: readonly Step[]): T => p.scoped(() => waysOf(p, label, of, ways, rest))
    if (step.op === 'switch') return ways.behind(lines, inside(asChoices(p, step)))
    if (step.op === 'block' || step.op === 'group') return ways.behind(lines, inside(step.steps))
    if (step.op !== 'if') return p.refuse(DUORYN.callbackReturn())
    const test = p.test(step.test)
    const [yes = ways.left(), no = ways.left()] = p.sides(
      [step.then, step.otherwise ?? []].map((of) => () => {
        begins(of)
        return inside(of)
      }),
      (lost) => ways.behind(lost, ways.left()),
    )
    return ways.behind(lines, ways.choice(test, yes, no))
  }
  return ways.behind(lines, after())
}

/** A body whose values `give` writes where they stand, or none when that needs one value for all of them. */
export function bodyWritten(
  p: Printer,
  { label, steps }: Of<'body'>,
  give: (value: Value) => string[],
): string[] | undefined {
  if (!isTree(label, steps)) return undefined
  const ways: Ways<readonly string[]> = {
    value: (value) => (value ? give(value) : []),
    choice: (test, yes, no) => [
      `if ${test} ${braces(yes)}${no.length ? ` else ${braces(no)}` : ''}`,
    ],
    left: () => [],
    behind: (lines, rest) => [...lines, ...rest],
    copies: 0,
  }
  return [...p.scoped(() => waysOf(p, label, steps, ways))]
}

const tailOf = (p: Printer, label: string, steps: readonly Step[], want?: Type): Tail =>
  waysOf<Tail>(p, label, steps, {
    value: (value) => ({
      lines: [],
      end: value ? p.value(value, want) : { code: NOTHING, type: nothing('undefined') },
    }),
    choice: (test, yes, no) => ({ lines: [], end: { test, yes, no } }),
    left: () => ({ lines: [], end: 'left' }),
    behind: (lines, rest) => ({ lines: [...lines, ...rest.lines], end: rest.end }),
    copies: 0,
  })

/** The type of all values that the body may give. */
function typesOf(p: Printer, { end }: Tail): Type {
  if (end === 'left') return NEVER
  if ('code' in end) return end.type
  const [yes, no] = [typesOf(p, end.yes), typesOf(p, end.no)]
  return mix(yes, no) ?? p.refuse(DUORYN.mixedValue(typeText(yes), typeText(no)))
}

/** Each value that the body may give. */
function given({ end }: Tail): Code[] {
  if (end === 'left') return []
  return 'code' in end ? [end] : [...given(end.yes), ...given(end.no)]
}

/** Whether every way leaves the function. */
const leaves = ({ end }: Tail): boolean =>
  end === 'left' || ('test' in end && leaves(end.yes) && leaves(end.no))

/** Such statements as one. Duoryn wants a value behind them all the same, and nothing comes there. */
function left(p: Printer, { lines, end }: Tail): string {
  const last =
    end !== 'left' && 'test' in end
      ? [`if ${end.test} { ${left(p, end.yes)} } else { ${left(p, end.no)} }`]
      : []
  return `if true { ${[...lines, ...last].join('; ')} }`
}

/** The statements of the body, and its value at the end. */
function tailCode(p: Printer, tail: Tail, type: Type): string[] {
  const { lines, end } = tail
  if (end === 'left' || leaves(tail)) return [left(p, tail), p.never(type)]
  if ('code' in end) return [...lines, p.fit(end, type)]
  const [yes, no] = [end.yes, end.no].map((branch) => tailCode(p, branch, type).join('; '))
  return [...lines, `(if ${end.test} { ${yes} } else { ${no} })`]
}
