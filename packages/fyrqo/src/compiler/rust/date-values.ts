/**
 * Dates in the Rust build, which has no value for one: a variable that holds a date holds its time. That is enough for
 * what is the same in every zone, `date.getUTCDay()` and `end - start`; whoever wants the date itself gets a refusal.
 */
import { unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { isDateMethod, isLocalDate } from '../targets/dates.ts'
import { held, leaf, type Value } from '../targets/form.ts'
import { VALUES } from '../targets/rules/values.ts'
import { readIsoDate } from './date.ts'
import type { Emitter, Node, Scope } from './emit.ts'
import { isNewDate, knownOf } from './known.ts'
import { literal } from './nodes.ts'

type DateEmitter = Pick<Emitter, 'arity' | 'fail' | 'value'>

/** Operators that take the time of a date. `+` takes its text, and `===` asks whether it is the same date. */
const ON_TIMES = /^([-*/%]|\*\*|[<>]=?)$/

/** The time of the date that `node` gives, or nothing when it gives none. */
export function timeOf(em: DateEmitter, node: Node, scope: Scope): Value | undefined {
  const e = unwrapTs(node)
  if (e.type === 'Identifier') {
    const b = scope.get(e.name)
    return b?.kind === 'date' ? held(b.variable) : undefined
  }
  if (!isNewDate(e) || scope.get('Date')) return undefined
  const [from, more]: Node[] = e.arguments
  const at: number = e.start
  if (!from) return { op: 'builtin', name: 'Date.now', args: [], known: 'number', at }
  if (more || from.type === 'SpreadElement') return em.fail(more ?? from, VALUES.dateParts())
  const other = timeOf(em, from, scope)
  if (other) return other
  const text = literal(from)?.value
  if (typeof text === 'string') return written(em, from, text)
  // What a text from outside means, each engine decides for some, and the zone of the server for others.
  if (knownOf(from, scope) !== 'number') em.fail(e, VALUES.date())
  return { op: 'date', way: 'new', args: [em.value(from, scope)], at }
}

function written(em: DateEmitter, from: Node, text: string): Value {
  const read = readIsoDate(text)
  if (read.kind === 'local') return em.fail(from, VALUES.dateOffset(text))
  if (read.kind === 'format') return em.fail(from, VALUES.dateText(text))
  return Number.isNaN(read.time)
    ? leaf('fyrqo::Value::Number(f64::NAN)')
    : { op: 'number', value: read.time }
}

/** `date.getTime()`, `new Date().getUTCFullYear()` */
export function dateCall(em: DateEmitter, e: Node, scope: Scope): Value | undefined {
  const callee = unwrapTs(e.callee)
  const name = nameOf(callee.property) ?? ''
  // What a text means is asked when the code runs there: `new Date(text).toISOString()`.
  if (!isDateMethod(name) || (name === 'toISOString' && isNewDate(callee.object))) return undefined
  const of = timeOf(em, callee.object, scope)
  if (!of) return undefined
  if (isLocalDate(name)) return em.fail(e, VALUES.dateLocal(name))
  em.arity(e, 0, `.${name}()`)
  return { op: 'dateMethod', of, name, at: e.start }
}

/** A side of `end - start`, when it is a date. */
export const timeIn = (
  em: DateEmitter,
  operator: string,
  side: Node,
  scope: Scope,
): Value | undefined => (ON_TIMES.test(operator) ? timeOf(em, side, scope) : undefined)
