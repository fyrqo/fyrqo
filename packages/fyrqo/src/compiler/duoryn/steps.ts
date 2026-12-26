/** The statements of the form as Duoryn. */

import type { Failure, Reason, Step, Value } from '../targets/form.ts'
import {
  type Empty,
  join,
  missing,
  NEVER,
  nothing,
  same,
  type Type,
  typeText,
} from '../targets/types.ts'
import { text } from './names.ts'
import { type Code, NOTHING, type Printer, sameNames } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, equals, iterated, math, type Of, truth } from './values.ts'

/**
 * How the text of an error begins that `error(status, text)` and `notFound(text)` make. The status and a blank follow,
 * and then the text. Any other error is one of `new Error(text)`.
 */
export const ANSWER = '\u0001'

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
    if (ends([step])) break
  }
  return out
}

/** Whether nothing comes after these. */
export function ends(steps: readonly Step[]): boolean {
  return steps.some((step) => {
    switch (step.op) {
      case 'return':
      case 'throw':
        return true
      case 'block':
      case 'group':
        return ends(step.steps)
      case 'if':
        return ends(step.then) && step.otherwise !== undefined && ends(step.otherwise)
      case 'switch':
        return (
          step.cases.some(({ test }) => !test) &&
          step.cases.every(
            ({ steps }, i) => ends(steps) || (steps.length === 0 && i < step.cases.length - 1),
          )
        )
      default:
        return false
    }
  })
}

function statement(p: Printer, step: Step): string[] {
  if ('at' in step) p.here = step.at
  switch (step.op) {
    case 'let':
      return declared(p, step)
    case 'keep': {
      const { code, type } = p.value(step.value)
      const name = p.fresh('part')
      p.hold(step.name, { code: name, type })
      return [`let ${name} = ${code}`]
    }
    case 'group':
      return statements(p, step.steps)
    case 'block':
      // Every name in a function is another one, so the block needs no braces.
      return p.scoped(() => statements(p, step.steps))
    case 'set':
      return set(p, step)
    case 'do':
      return step.value.op === 'undefined' ? [] : [`let _ = ${p.value(step.value).code}`]
    case 'if': {
      const test = p.test(step.test)
      const then = block(p, step.then)
      const otherwise = step.otherwise?.length ? ` else ${block(p, step.otherwise)}` : ''
      return [`if ${test} ${then}${otherwise}`]
    }
    case 'loop': {
      const over = iterated(p, p.value(step.over))
      const of = over.type.is === 'list' ? over.type.of : NEVER
      const item = p.fresh(nameIn(step.takes, step.helpers.item, 'item'))
      const lines = p.scoped(() => {
        p.hold(step.helpers.item, { code: item, type: of })
        return [...statements(p, step.takes), ...statements(p, step.steps)]
      })
      return [`for ${item} in ${over.code} ${braces(lines)}`]
    }
    case 'switch':
      return select(p, step)
    case 'leave':
      return p.refuse(DUORYN.switchFalls())
    case 'return':
      if (step.ending.from === 'body') p.refuse(DUORYN.callbackReturn())
      return [p.returned(step.value)]
    case 'throw':
      return [p.thrown(failure(p, step.error))]
    case 'try':
      return p.refuse(DUORYN.tryCatch())
    case 'rust':
      return p.refuse(DUORYN.unfinished())
  }
}

/** What a variable without a value holds until it gets one. TypeScript sees to it that nothing reads it before. */
function unset(p: Printer, type: Type): string {
  switch (type.is) {
    case 'text':
      return '""'
    case 'number':
      return '0.0'
    case 'flag':
      return 'false'
    case 'list':
      return p.empty(type.of)
    default:
      return p.refuse(DUORYN.unfinished())
  }
}

/** The variable of the app that a helper goes to as it is, to name the helper by it. `or`: when there is none. */
export function nameIn(takes: readonly Step[], helper: string, or: string): string {
  const step = takes.find((s) => s.op === 'let' && 'name' in s.value && s.value.name === helper)
  return step?.op === 'let' ? step.place.name : or
}

function declared(
  p: Printer,
  { place, changes, value, at }: Extract<Step, { op: 'let' }>,
): string[] {
  const says = p.around.types.at(at) ?? p.refuse(DUORYN.unfinished(), at)
  p.typed(says, at)
  const word = changes ? 'var' : 'let'
  if (value.op === 'undefined' && !missing(says)) {
    const code = unset(p, says)
    return [`${word} ${p.declare(place.name, says)} = ${code}`]
  }
  const code = p.value(value, says)
  const held = value.op === 'helper' || value.op === 'position'
  if (held && !changes && same(code.type, says)) {
    p.hold(place.name, code)
    return []
  }
  const type = inferred(says, code.type) ? code.type : says
  const fitted = p.fit(code, type)
  return [`${word} ${p.declare(place.name, type)} = ${fitted}`]
}

/** Whether nobody wrote the type `says`, whose fields TypeScript then has in an order of its own. */
const inferred = (says: Type, has: Type): boolean =>
  says.is === 'record' && says.name === undefined && has.is === 'record' && sameNames(says, has)

function set(p: Printer, { place, operator, value, at }: Extract<Step, { op: 'set' }>): string[] {
  if (place.is === 'module' || place.is === 'constant') return p.refuse(DUORYN.state(), at)
  const held = p.held(place.name)
  const assign = (code: string): string => `${held.code} = ${code}`
  switch (operator) {
    case undefined:
      return [assign(p.as(value, held.type))]
    case '??':
      if (!missing(held.type)) return []
      return [`if ${held.code}.isNone() ${braces([assign(p.as(value, held.type))])}`]
    case '||':
      return [`if !${truth(p, held)} ${braces([assign(p.as(value, held.type))])}`]
    case '&&':
      return [`if ${truth(p, held)} ${braces([assign(p.as(value, held.type))])}`]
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

/** `switch`, as an `if` for each body. */
function select(
  p: Printer,
  { value, cases, helpers, at }: Extract<Step, { op: 'switch' }>,
): string[] {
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
  const on = p.value(value)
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

/* ------------------------------------------------------------ errors */

/** The text of what is thrown. */
function failure(p: Printer, error: Failure): string {
  switch (error.is) {
    case 'error':
      return reason(p, error.text)
    case 'missing':
      return `(${text(`${ANSWER}404 `)} + ${reason(p, error.text)})`
    case 'answer': {
      const { status: written } = error
      if (written?.op === 'number')
        return `(${text(`${ANSWER}${written.value} `)} + ${reason(p, error.text)})`
      const status = error.status && p.value(error.status)
      if (status?.type.is !== 'number') return p.refuse(DUORYN.thrown())
      return `(${text(ANSWER)} + ${asText(p, status)} + " " + ${reason(p, error.text)})`
    }
    default:
      return p.refuse(DUORYN.thrown())
  }
}

function reason(p: Printer, { value, or }: Reason): string {
  if (!value) return text(or)
  const code = p.value(value)
  const empty: Empty | undefined = missing(code.type)
  if (empty === 'either') p.refuse(DUORYN.whichMissing())
  if (empty !== 'undefined') return asText(p, code)
  if (code.type.is === 'nothing') return p.after(code.code, text(or))
  return p.match(code, (some) => asText(p, some), text(or))
}

/* ------------------------------------------------------------ the body of a callback */

/** Statements, and the value after them. */
interface Tail {
  readonly lines: readonly string[]
  /** `left`: the last statement leaves the function. */
  readonly end: Code | { test: string; yes: Tail; no: Tail } | 'left'
}

/** A function's body where it stands. Each `return` has to be the last thing on its way, as Duoryn has blocks for. */
export function bodyValue(p: Printer, { label, steps }: Of<'body'>, want?: Type): Code {
  const tail = p.scoped(() => tailOf(p, label, steps, want))
  const type = typesOf(p, tail)
  const lines = tailCode(p, tail, type)
  return { code: p.block(lines.slice(0, -1), lines.at(-1) ?? NOTHING), type }
}

/** Whether a `return` in the step gives the value of the body. */
function returns(step: Step, label: string): boolean {
  switch (step.op) {
    case 'return':
      return step.ending.from === 'body' && step.ending.label === label
    case 'block':
    case 'group':
    case 'loop':
      return step.steps.some((s) => returns(s, label))
    case 'if':
      return [...step.then, ...(step.otherwise ?? [])].some((s) => returns(s, label))
    case 'switch':
      return step.cases.some(({ steps }) => steps.some((s) => returns(s, label)))
    default:
      return false
  }
}

function tailOf(p: Printer, label: string, steps: readonly Step[], want?: Type): Tail {
  const lines: string[] = []
  const inside = (of: readonly Step[]): Tail => p.scoped(() => tailOf(p, label, of, want))
  for (const [i, step] of steps.entries()) {
    if (step.op === 'return' && returns(step, label))
      return { lines, end: p.value(step.value, want) }
    if (!returns(step, label)) {
      lines.push(...statement(p, step))
      if (ends([step])) return { lines, end: 'left' }
      continue
    }
    if ((step.op === 'block' || step.op === 'group') && ends(step.steps)) {
      const last = inside(step.steps)
      return { lines: [...lines, ...last.lines], end: last.end }
    }
    if (step.op !== 'if') return p.refuse(DUORYN.callbackReturn())
    const test = p.test(step.test)
    /** The branch, and what follows it when it does not end. */
    const branch = (of: readonly Step[]): Tail => {
      if (ends(of)) return inside(of)
      if (of.some((s) => returns(s, label))) return p.refuse(DUORYN.callbackReturn())
      const first = p.scoped(() => statements(p, of))
      const rest = tailOf(p, label, steps.slice(i + 1), want)
      return { lines: [...first, ...rest.lines], end: rest.end }
    }
    return { lines, end: { test, yes: branch(step.then), no: branch(step.otherwise ?? []) } }
  }
  return { lines, end: { code: NOTHING, type: nothing('undefined') } }
}

/** The type of all values that the body may give. */
function typesOf(p: Printer, { end }: Tail): Type {
  if (end === 'left') return NEVER
  if ('code' in end) return end.type
  const [yes, no] = [typesOf(p, end.yes), typesOf(p, end.no)]
  return join(yes, no) ?? p.refuse(DUORYN.mixedValue(typeText(yes), typeText(no)))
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
