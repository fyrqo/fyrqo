/** The expressions of the form as Duoryn, each with its type. */

import type { Builtin } from '../targets/builtins.ts'
import type { Comparison, Item, MathOperator, RecordPart, Value } from '../targets/form.ts'
import {
  type Empty,
  FLAG,
  JSON_TEXT,
  listOf,
  maybe,
  missing,
  NEVER,
  NUMBER,
  nothing,
  present,
  type RecordType,
  TEXT,
  type Type,
  typeText,
} from '../targets/types.ts'
import { each } from './each.ts'
import type { HelperName } from './helpers.ts'
import { json, keysOf, valuesOf } from './json.ts'
import { component, flow, markup, part } from './markup.ts'
import { method } from './methods.ts'
import { number, text } from './names.ts'
import { itemsOf, made, originOf } from './origin.ts'
import { fetched, received } from './outside.ts'
import { isLetter, isPlain, lengthOf, letterOf, ordered, side } from './positions.ts'
import {
  type Code,
  fieldName,
  fieldsOf,
  NOTHING,
  type Printer,
  sameNames,
  unread,
} from './print.ts'
import { answered, requested } from './request.ts'
import { DUORYN } from './rules.ts'
import { bodyValue, nameIn, statements } from './steps.ts'
import {
  literalNumber,
  wholeCompare,
  wholeNumber,
  wholeRest,
  wholeSum,
  wholeText,
} from './whole.ts'

export type Of<Op extends Value['op']> = Extract<Value, { op: Op }>

const flag = (code: string): Code => ({ code, type: FLAG })

/** `value` as Duoryn. `want`: the type that it should have, which what it is alone may not say. */
export function written(p: Printer, value: Value, want: Type | undefined): Code {
  switch (value.op) {
    case 'undefined':
    case 'null':
      return { code: NOTHING, type: nothing(value.op) }
    case 'boolean':
      return flag(String(value.value))
    case 'number':
      return literalNumber(value.value)
    case 'text':
      return { code: literal(p, value.value), type: TEXT, plain: isPlain(value.value) }
    case 'name':
      return name(p, value)
    case 'helper':
    case 'position':
      return p.held(value.name)
    case 'template':
      return template(p, value)
    case 'math':
      return math(p, value.operator, p.value(value.left), p.value(value.right))
    case 'compare':
      return compare(p, value)
    case 'unary':
      return unary(p, value)
    case 'logical':
      return logical(p, value, want)
    case 'choice': {
      const test = p.test(value.test)
      // What `catch` gives is always an error here, so the other side never runs.
      if (value.test.op === 'isError') return p.value(value.then, want)
      const [yes, no] = either(p, value.then, value.otherwise, want)
      const type = p.both(yes.type, no.type)
      const code = `(if ${test} { ${p.fit(yes, type)} } else { ${p.fit(no, type)} })`
      return { code, type, ...originOf(yes, no) }
    }
    case 'list':
      return list(p, value.items, want)
    case 'record':
      return record(p, value, want)
    case 'field':
      return field(p, value)
    case 'item':
      return item(p, value, false)
    case 'chain':
      return chain(p, value)
    case 'maybe':
      return tested(p, value)
    case 'method':
      return method(p, value)
    case 'each':
      return each(p, value, want)
    case 'body':
      return bodyValue(p, value, want)
    case 'builtin':
      return builtin(p, value)
    case 'call':
      return call(p, value)
    case 'default':
      return withDefault(p, value, want)
    case 'fields':
      return there(p, p.value(value.value))
    case 'markup':
      return markup(p, value)
    case 'component':
      return component(p, value)
    case 'part':
      return part(p, value)
    case 'shown':
    case 'rows':
      return flow(p, value)
    case 'items': {
      const code = p.value(value.value)
      return iterated(p, code)
    }
    case 'rest':
      return p.refuse(DUORYN.rest())
    case 'caught':
      return p.held(value.name)
    case 'isError':
      // Whatever is thrown here is one.
      return p.value(value.value).error ? flag('true') : p.refuse(DUORYN.errorValue())
    case 'sort':
      return sort(p, value)
    case 'error':
      return p.refuse(DUORYN.errorValue())
    case 'request':
      return requested(p, value)
    case 'answer':
      return answered(p, value)
    case 'fetch':
      return fetched(p, value)
    case 'received':
      return received(p, value, want)
    case 'setCookie':
    case 'setHeader':
      return p.refuse(DUORYN.builtin('the result of cookies.set() or setHeader()'))
    case 'rust':
      return value.waits === undefined
        ? p.refuse(DUORYN.unfinished())
        : p.refuse(DUORYN.waits(), value.waits)
  }
}

/** `[...items].sort((a, b) => a.price - b.price)`. Each sort leaves what is equal in its order, so the first key is last. */
function sort(p: Printer, { of, keys, at }: Of<'sort'>): Code {
  const list = there(p, p.value(of))
  p.here = at
  const { type } = list
  if (type.is === 'unclear') p.refuse(DUORYN.type(type.what))
  if (type.is !== 'list') return p.refuse(DUORYN.method('sort'))
  // `sort` puts what is `undefined` last, without asking the comparison.
  if (!keys || missing(type.of)) return p.refuse(DUORYN.sortOrder())
  if (keys === 'text') {
    if (type.of.is !== 'text') return p.refuse(DUORYN.sortOrder())
    return { code: p.js('js_sorted', list.code), type, own: true }
  }
  const code = [...keys].reverse().reduce((sorted, { item, takes, value, descending }) => {
    const name = p.fresh(nameIn(takes, item, 'item'))
    const { risks } = p
    const key = p.scoped(() => {
      p.hold(item, { code: name, type: type.of, ...originOf(list) })
      const before = statements(p, takes)
      const by = numeric(p, p.value(value))
      // Without a `-0`, which equals `0` in JavaScript.
      return p.block(before, `(${descending ? `(-${by})` : by} + 0.0)`)
    })
    // How often JavaScript asks for it, and whether it does at all, depends on the engine.
    if (p.risks > risks) p.refuse(DUORYN.sortOrder(), at)
    return `${sorted}.sortedBy(${name} => ${key})`
  }, list.code)
  return { code, type, ...itemsOf(list) }
}

/** The value, once it is sure that it is there. */
export function there(p: Printer, code: Code): Code {
  if (missing(code.type)) p.refuse(DUORYN.mayBeMissing(typeText(code.type)))
  return code
}

/** Two values that one thing may have. An object that is written out takes its type from the other one. */
function either(p: Printer, a: Value, b: Value, want: Type | undefined): [Code, Code] {
  if (want || a.op !== 'record') {
    const first = p.value(a, want)
    return [first, p.value(b, want ?? present(first.type))]
  }
  const second = p.value(b)
  return [p.value(a, present(second.type)), second]
}

export function literal(p: Printer, value: string): string {
  if (/\p{Surrogate}/u.test(value)) p.refuse(DUORYN.halfCharacter())
  return text(value)
}

function name(p: Printer, { place, changes, at }: Of<'name'>): Code {
  switch (place.is) {
    case 'variable':
    case 'text':
    case 'number':
      return p.narrowed(p.held(place.name), at, changes)
    case 'constant':
      return p.narrowed(p.around.constant(place.path, at), at, false)
    case 'module':
      return p.refuse(DUORYN.state(), at)
  }
}

/* ------------------------------------------------------------ text */

/** `String(value)`. */
export function asText(p: Printer, { code, type, whole }: Code): string {
  switch (type.is) {
    case 'text':
      return code
    case 'number':
      return whole ? wholeText(whole) : p.js('js_number', code)
    case 'flag':
      return p.js('js_flag', code)
    case 'maybe':
      return p.match({ code, type }, (value) => asText(p, value), text(emptyText(p, type.empty)))
    case 'nothing':
      return p.after(code, text(emptyText(p, type.empty)))
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    default:
      return p.refuse(DUORYN.asText(typeText(type)))
  }
}

/** The same for one of two values, which need no type in common to be written. */
function shownText(p: Printer, value: Value): string {
  if (value.op === 'choice') {
    const test = p.test(value.test)
    if (value.test.op === 'isError') return shownText(p, value.then)
    return `(if ${test} { ${shownText(p, value.then)} } else { ${shownText(p, value.otherwise)} })`
  }
  if (value.op !== 'logical' || value.operator !== '??') return asText(p, p.value(value))
  const first = p.value(value.left)
  if (!missing(first.type)) return asText(p, first)
  const second = shownText(p, value.right)
  if (first.type.is === 'nothing') return p.after(first.code, second)
  return p.match(first, (some) => asText(p, some), second)
}

const emptyText = (p: Printer, empty: Empty): string =>
  empty === 'either' ? p.refuse(DUORYN.whichMissing()) : empty

function template(p: Printer, { texts, values }: Of<'template'>): Code {
  const parts = texts.flatMap((part, i) => {
    const value = values[i]
    return [...(part ? [literal(p, part)] : []), ...(value ? [shownText(p, value)] : [])]
  })
  if (parts.length === 0) return { code: '""', type: TEXT }
  return { code: parts.length === 1 ? parts.join('') : `(${parts.join(' + ')})`, type: TEXT }
}

/* ------------------------------------------------------------ operators */

/** The number that a calculation needs. */
export function numeric(p: Printer, code: Code): string {
  there(p, code)
  return code.type.is === 'number' ? code.code : p.refuse(DUORYN.numbersOnly(typeText(code.type)))
}

export function math(p: Printer, operator: MathOperator, left: Code, right: Code): Code {
  // With `null` on one side, JavaScript adds numbers unless the other one is a text.
  if (operator === '+' && (left.type.is === 'text' || right.type.is === 'text'))
    return { code: `(${asText(p, left)} + ${asText(p, right)})`, type: TEXT }
  if (operator === '**') p.refuse(DUORYN.power())
  const whole = operator === '%' ? wholeRest(p, left, right) : wholeSum(operator, left, right)
  if (whole) return whole
  return { code: `(${numeric(p, left)} ${operator} ${numeric(p, right)})`, type: NUMBER }
}

const ORDER = new Set<Comparison>(['<', '>', '<=', '>='])

function compare(p: Printer, { operator, left, right, at }: Of<'compare'>): Code {
  const [a, b] = [side(p, left, right), side(p, right, left)]
  p.here = at
  const whole = wholeCompare(operator, a, b)
  if (whole) return flag(whole)
  if (ORDER.has(operator)) {
    if (present(a.type).is === 'text' && present(b.type).is === 'text')
      return flag(ordered(p, operator, a, b))
    return flag(`(${numeric(p, a)} ${operator} ${numeric(p, b)})`)
  }
  const equal =
    isLetter(a, right) ??
    isLetter(b, left) ??
    equals(p, a, b, operator === '==' || operator === '!=')
  return flag(operator.startsWith('!') ? `(!${equal})` : equal)
}

/** `a === b`, or `a == b` when `loose`. */
export function equals(p: Printer, a: Code, b: Code, loose = false): string {
  const [x, y] = [missing(a.type), missing(b.type)]
  /** Whether a missing value on one side equals one on the other. */
  const alike = (): boolean => {
    if (loose) return true
    if (x === 'either' || y === 'either') p.refuse(DUORYN.whichMissing())
    return x === y
  }
  if (a.type.is === 'nothing' || b.type.is === 'nothing') {
    const [value, other] = b.type.is === 'nothing' ? [a, b] : [b, a]
    const both = missing(value.type) !== undefined && alike()
    if (value.type.is === 'maybe' && both) return `${value.code}.isNone()`
    return p.block(
      [value, other].flatMap(({ code }) => unread(code)),
      String(both),
    )
  }
  const [of, other] = [present(a.type), present(b.type)]
  if (of.is !== other.is) p.refuse(DUORYN.otherKinds(typeText(a.type), typeText(b.type)))
  if (!/^(text|number|flag)$/.test(of.is)) p.refuse(DUORYN.identity())
  if (x && y && !alike()) p.refuse(DUORYN.whichMissing())
  const one = (code: Code, empty: Empty | undefined, against: Empty | undefined): string =>
    against && !empty ? `Some(${code.code})` : code.code
  return `(${one(a, x, y)} == ${one(b, y, x)})`
}

/** Whether a value counts as true. */
export function truth(p: Printer, { code, type }: Code): string {
  switch (type.is) {
    case 'flag':
      return code
    case 'number':
      return p.js('js_true', code)
    case 'text':
      return `(${code} != "")`
    case 'maybe':
      return type.of.is === 'list' || type.of.is === 'record'
        ? `${code}.isSome()`
        : p.match({ code, type }, (value) => truth(p, value), 'false')
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    case 'markup':
      return p.refuse(DUORYN.shownTruth())
    case 'never':
      return p.fit({ code, type }, FLAG)
    default:
      return p.after(code, String(type.is !== 'nothing'))
  }
}

export function condition(p: Printer, value: Value): string {
  if (value.op === 'unary' && value.operator === '!') return `(!${p.test(value.value)})`
  if (value.op === 'logical' && value.operator !== '??')
    return `(${p.test(value.left)} ${value.operator} ${p.test(value.right)})`
  return truth(p, p.value(value))
}

function unary(p: Printer, { operator, value }: Of<'unary'>): Code {
  switch (operator) {
    case '!':
      return flag(`(!${p.test(value)})`)
    case '-':
      if (value.op === 'number') return literalNumber(-value.value)
      return { code: `(-${numeric(p, p.value(value))})`, type: NUMBER }
    case '+':
      return { code: numeric(p, p.value(value)), type: NUMBER }
    default:
      return p.refuse(DUORYN.builtin(operator))
  }
}

/** What `type` is when it does not count as true. */
const falsy = (type: Type): Type => {
  const of = present(type)
  const empty = missing(type)
  if (of.is !== 'list' && of.is !== 'record') return type
  return empty ? nothing(empty) : NEVER
}

function logical(p: Printer, { operator, left, right }: Of<'logical'>, want?: Type): Code {
  const first = p.value(left, want)
  if (operator === '??') {
    if (!missing(first.type)) return first
    return orElse(p, first, p.value(right, want ?? present(first.type)))
  }
  const second = p.value(right, want ?? present(first.type))
  if (first.type.is === 'flag' && second.type.is === 'flag')
    return flag(`(${first.code} ${operator} ${second.code})`)
  const kept = p.fresh('left')
  const before = [`let ${kept} = ${first.code}`]
  const test = truth(p, { code: kept, type: first.type })
  if (operator === '||') {
    const type = p.both(present(first.type), second.type)
    const sure = missing(first.type) ? p.js('js_sure', kept) : kept
    if (first.type.is === 'nothing') return { ...second, code: p.block(before, second.code) }
    const yes = p.fit({ code: sure, type: present(first.type) }, type)
    return {
      code: p.block(before, `(if ${test} { ${yes} } else { ${p.fit(second, type)} })`),
      type,
      ...originOf(first, second),
    }
  }
  const not = falsy(first.type)
  const type = p.both(not, second.type)
  // What always counts as true never gives itself.
  if (not.is === 'never') return { ...second, code: p.block(before, second.code) }
  const no = p.fit({ code: kept, type: not }, type)
  const code = p.block(before, `(if ${test} { ${p.fit(second, type)} } else { ${no} })`)
  return { code, type, ...originOf(first, second) }
}

/** `first`, or `second` where it is missing. */
function orElse(p: Printer, first: Code, second: Code): Code {
  if (first.type.is === 'nothing') return { ...second, code: p.after(first.code, second.code) }
  const type = p.both(present(first.type), second.type)
  const code = p.match(first, (value) => p.fit(value, type), p.fit(second, type))
  return { code, type, ...originOf(first, second) }
}

/** `value`, and `or` in place of `undefined`, but not of `null`. */
function withDefault(p: Printer, { value, or }: Of<'default'>, want?: Type): Code {
  const first = p.value(value, want)
  const empty = missing(first.type)
  if (empty === 'either') p.refuse(DUORYN.whichMissing())
  if (empty !== 'undefined') return first
  return orElse(p, first, p.value(or, want ?? present(first.type)))
}

/* ------------------------------------------------------------ lists and records */

/** What a spread, a pattern or a loop reads from a value. */
export function iterated(p: Printer, code: Code): Code {
  there(p, code)
  if (code.type.is === 'text')
    return { code: `${code.code}.chars()`, type: listOf(TEXT), own: true }
  if (code.type.is === 'list') return code
  if (code.type.is === 'unclear') p.refuse(DUORYN.type(code.type.what))
  return p.refuse(DUORYN.unfinished())
}

/** One item of a list, or all of another one. */
export interface Part {
  readonly spread: boolean
  readonly code: Code
}

function list(p: Printer, items: readonly Item[], want: Type | undefined): Code {
  // Where only the JSON counts, the items need no type in common.
  if (p.writesJson && !items.some(({ spread }) => spread)) {
    const each = items.map(({ value }) => json(p, p.inside(value)).code)
    const code = each.length ? `("[" + ${each.join(' + "," + ')} + "]")` : '"[]"'
    return { code, type: JSON_TEXT, made: true, own: true }
  }
  const wanted = want && present(want)
  const of = wanted?.is === 'list' ? wanted.of : undefined
  // Without a type that is wanted, each item is taken for one like those before it.
  let like = of
  const parts = items.map(({ spread, value }): Part => {
    const code = spread ? p.value(value, like && listOf(like)) : p.inside(value, like)
    const part = { spread, code: spread ? iterated(p, code) : code }
    like ??= itemType(part)
    return part
  })
  return joined(p, parts, of)
}

/** The type of the items that a part gives. */
const itemType = ({ spread, code: { type } }: Part): Type =>
  spread && type.is === 'list' ? type.of : type

/** A list of these parts. */
export function joined(p: Printer, parts: readonly Part[], want?: Type): Code {
  const of = want ?? parts.map(itemType).reduce((a, b) => p.both(a, b), NEVER)
  const type = listOf(of)
  p.typed(type)
  const groups: string[] = []
  let some: string[] = []
  const flush = (): void => {
    if (some.length) groups.push(`[${some.join(', ')}]`)
    some = []
  }
  for (const { spread, code } of parts) {
    if (!spread) some.push(p.fit(code, of))
    else {
      flush()
      groups.push(p.fit(code, type))
    }
  }
  flush()
  if (groups.length === 0) return { code: p.empty(of), type, own: true }
  const code = groups.length === 1 ? groups.join('') : `(${groups.join(' + ')})`
  const origins = parts.map((part) => (part.spread ? itemsOf(part.code) : originOf(part.code)))
  return { code, type, made: origins.every((o) => o.made), own: origins.every((o) => o.own) }
}

/** The fields that a literal has so far, in the order that JavaScript gives them. */
type Fields = Map<string, Code>

const fieldKey = (p: Printer, key: string | Value): string => {
  if (typeof key === 'string') return key
  return key.op === 'text' ? key.value : p.refuse(DUORYN.computedField())
}

/** JavaScript puts names like `1` before all others, in the order of the numbers. */
const isIndex = (key: string): boolean => /^(0|[1-9]\d*)$/.test(key)

function record(p: Printer, { parts, at }: Of<'record'>, want: Type | undefined): Code {
  const wanted = want && present(want)
  const type = wanted?.is === 'record' ? wanted : undefined
  const fields: Fields = new Map()
  const before: string[] = []
  const spreads = parts.some((part) => 'spread' in part)
  const sources: Code[] = []
  /** Fields that JavaScript may not have, though Duoryn has a missing value for them. */
  const loose = new Set<string>()
  const put = (key: string, code: Code): void => {
    if (isIndex(key)) p.refuse(DUORYN.numberField(key), at)
    // The place of the field depends on whether it was there.
    if (loose.has(key) && [...fields.keys()].at(-1) !== key) p.refuse(DUORYN.spreadOver(key), at)
    loose.delete(key)
    if (!spreads) {
      fields.set(key, code)
      return
    }
    const name = p.fresh(key)
    before.push(`let ${name} = ${code.code}`)
    fields.set(key, { ...code, code: name, whole: undefined })
  }
  for (const part of parts) fieldsIn(p, part, type, { fields, loose, before, sources, put, at })
  p.here = at
  const record = finished(p, fields, before, type)
  // A spread copies all that is there.
  const origin = originOf(...fields.values())
  return { ...record, ...origin, made: origin.made && sources.every(made) }
}

interface Putting {
  fields: Fields
  loose: Set<string>
  before: string[]
  /** What is spread into it. */
  sources: Code[]
  put(key: string, code: Code): void
  at: number
}

function fieldsIn(
  p: Printer,
  part: RecordPart,
  type: RecordType | undefined,
  { fields, loose, before, sources, put, at }: Putting,
): void {
  if ('fields' in part) {
    for (const { name, value } of part.fields) {
      const key = fieldKey(p, name)
      put(key, p.inside(value, type?.fields.get(key)))
    }
    return
  }
  const from = there(p, p.value(part.spread))
  if (from.type.is !== 'record') {
    p.refuse(DUORYN.otherType(typeText(from.type), 'an object'))
    return
  }
  sources.push(from)
  const all = p.fresh('all')
  before.push(`let ${all} = ${from.code}`)
  for (const [key, of] of from.type.fields) {
    const open = missing(of) === 'undefined'
    if (open && fields.has(key)) p.refuse(DUORYN.spreadOver(key), at)
    put(key, { code: `${all}.${fieldName(key)}`, type: of, ...originOf(from) })
    if (open) loose.add(key)
  }
}

/** The record of these fields. */
function finished(
  p: Printer,
  fields: Fields,
  before: readonly string[],
  type: RecordType | undefined,
): Code {
  const own: RecordType = {
    is: 'record',
    name: type?.name,
    fields: new Map([...fields].map(([key, { type: of }]) => [key, of])),
  }
  const all = type ? asWanted(p, own, type) : own
  const code = [...all.fields].map(([key, of]) => {
    const value = fields.get(key)
    const none = of.is === 'markup' ? '""' : value ? '' : p.none(of)
    return `${fieldName(key)}: ${value ? p.fit(value, of) : none}`
  })
  return {
    code: p.block(before, `${p.typed(all)} { ${code.join(', ')} }`),
    type: all,
  }
}

/** The type of a record with the fields of `own` where one of the type `type` is wanted. */
function asWanted(p: Printer, own: RecordType, type: RecordType): RecordType {
  const order = [...type.fields.keys()].filter((key) => own.fields.has(key))
  const left = [...type.fields].filter(([key]) => !own.fields.has(key))
  if (
    order.length < own.fields.size ||
    left.some(([, of]) => of.is !== 'markup' && missing(of) !== 'undefined')
  )
    return p.refuse(DUORYN.otherType(fieldsOf(own), fieldsOf(type)))
  if ([...own.fields.keys()].every((key, i) => key === order[i])) return type
  // TypeScript has the fields of a type that nobody wrote in an order of its own.
  if (type.name !== undefined || !sameNames(own, type)) p.refuse(DUORYN.fieldOrder(fieldsOf(type)))
  const fields = [...own.fields].map(([key, of]) => [key, type.fields.get(key) ?? of] as const)
  return { is: 'record', name: undefined, fields: new Map(fields) }
}

/* ------------------------------------------------------------ members */

function field(p: Printer, { of, name, at }: Of<'field'>): Code {
  const on = p.value(of)
  p.here = at
  there(p, on)
  const { code, type } = on
  // The text of a caught error is all that there is of it.
  if (on.error)
    return name === 'message'
      ? { code: p.js('js_message', code), type: TEXT }
      : p.refuse(DUORYN.errorValue())
  if (type.is === 'list') {
    if (name === 'length') return wholeNumber(`${code}.len`)
    if (isIndex(name)) return at0(p, on, literalNumber(Number(name)))
  }
  if (type.is === 'text' && name === 'length') return lengthOf(p, on)
  if (type.is === 'text' && isIndex(name))
    return letterOf(p, on, literalNumber(Number(name)), false)
  if (type.is === 'unclear') p.refuse(DUORYN.type(type.what))
  if (type.is === 'received') p.refuse(DUORYN.fetchAnswer())
  const has = type.is === 'record' ? type.fields.get(name) : undefined
  if (!has) return p.refuse(DUORYN.method(name))
  const read = { code: `${code}.${fieldName(name)}`, type: has, ...originOf(on) }
  // In a pattern, TypeScript says what the variable holds, after the default.
  return of.op === 'helper' ? read : p.narrowed(read, at, false)
}

/** The item at a position of a list, or nothing. */
function at0(p: Printer, on: Code, index: Code): Code {
  const { code, type } = on
  const of = type.is === 'list' ? type.of : NEVER
  // Two kinds of missing in one: no item there, and an item that is missing.
  if (missing(of)) p.refuse(DUORYN.whichMissing())
  p.typed(type)
  const found = index.whole
    ? p.js('js_item', code, index.whole)
    : p.js('js_at', code, numeric(p, index))
  return { code: found, type: maybe(of, 'undefined'), ...originOf(on) }
}

/** `of[index]`. `compared`: with what is no half of a character (`positions.ts`). */
export function item(p: Printer, { of, index, at }: Of<'item'>, compared: boolean): Code {
  const on = p.value(of)
  const key = p.value(index)
  p.here = at
  there(p, on)
  if (on.type.is === 'text') {
    numeric(p, key)
    return letterOf(p, on, key, compared)
  }
  if (on.type.is === 'unclear') p.refuse(DUORYN.type(on.type.what))
  if (on.type.is !== 'list') p.refuse(DUORYN.computedField())
  return at0(p, on, key)
}

/** `a?.b.c`: nothing, as soon as a `?.` finds nothing. */
function chain(p: Printer, { label, value }: Of<'chain'>): Code {
  const found: { from: Code; name: string }[] = []
  p.chains.push({ label, found })
  const last = p.value(value)
  p.chains.pop()
  if (found.length === 0) return last
  const type = maybe(last.type, 'undefined')
  p.typed(type)
  const code = found.reduceRight(
    (inside, { from, name }) =>
      `(match ${from.code} { Some(${name}) { ${inside} } None { ${type.is === 'nothing' ? NOTHING : p.none(type)} } })`,
    p.fit(last, type),
  )
  return { code, type, ...originOf(last) }
}

/** What stands before a `?.`. */
function tested(p: Printer, { value, label }: Of<'maybe'>): Code {
  const from = p.value(value)
  if (!missing(from.type)) return from
  if (from.type.is === 'nothing') p.refuse(DUORYN.unfinished())
  const name = p.fresh('some')
  const chained = p.chains.find((c) => c.label === label) ?? p.refuse(DUORYN.unfinished())
  chained.found.push({ from, name })
  return { ...from, code: name, type: present(from.type) }
}

/* ------------------------------------------------------------ calls */

const NUMBERS: Partial<Record<Builtin, number>> = {
  'Math.E': Math.E,
  'Math.PI': Math.PI,
  'Number.EPSILON': Number.EPSILON,
  'Number.MAX_SAFE_INTEGER': Number.MAX_SAFE_INTEGER,
  'Number.MIN_SAFE_INTEGER': Number.MIN_SAFE_INTEGER,
}

/** What Duoryn itself has with the same result. */
const SAME: Partial<Record<Builtin, string>> = {
  'Math.abs': 'abs',
  'Math.ceil': 'ceil',
  'Math.floor': 'floor',
  'Math.sqrt': 'sqrt',
}

const OWN: Partial<Record<Builtin, HelperName>> = {
  'Math.round': 'js_round',
  'Math.sign': 'js_sign',
  'Math.trunc': 'js_trunc',
}

/** `Number(value)`: of `null` it is 0, and of `undefined` no number. */
function numberOf(p: Printer, value: Code): Code {
  const { code, type } = value
  if (type.is === 'number') return value
  if (type.is === 'flag') return { code: `(if ${code} { 1.0 } else { 0.0 })`, type: NUMBER }
  if (type.is === 'text') return { code: p.js('js_from', code), type: NUMBER }
  if (type.is !== 'maybe' || type.empty === 'either')
    return p.refuse(DUORYN.numbersOnly(typeText(type)))
  const other = type.empty === 'null' ? '0.0' : '(0.0 / 0.0)'
  return { code: p.match(value, (there) => numberOf(p, there).code, other), type: NUMBER }
}

/** `parseInt(text)`, `parseInt(text, 10)` and `parseFloat(text)`, which make a text of whatever they get. */
function parsed(p: Printer, name: string, value: Code, radix: Value | undefined): string {
  const from = asText(p, value)
  if (name.endsWith('Float')) return p.js('js_parse_float', from)
  const ten = radix?.op === 'number' && radix.value === 10
  if (radix && !ten) return p.refuse(DUORYN.builtin(`${name}() with a base other than 10`))
  return p.js('js_parse_int', from, String(ten))
}

function builtin(p: Printer, { name, args, at }: Of<'builtin'>): Code {
  const constant = NUMBERS[name]
  if (constant !== undefined) return { code: number(constant), type: NUMBER }
  const shows = name === 'JSON.stringify'
  const given = args.map((arg) => (shows ? p.shown(arg) : p.value(arg)))
  p.here = at
  const [first] = given
  if (name === 'String' || name === 'Boolean') {
    if (!first) return name === 'String' ? { code: '""', type: TEXT } : flag('false')
    return name === 'String' ? { code: asText(p, first), type: TEXT } : flag(truth(p, first))
  }
  if (!first) return p.refuse(DUORYN.builtin(`${name}()`))
  if (/^(Number\.)?parse(Int|Float)$/.test(name))
    return { code: parsed(p, name, first, args[1]), type: NUMBER }
  if (name === 'Number') return numberOf(p, first)
  if (shows) return json(p, first)
  if (name === 'encodeURIComponent') return { code: p.js('js_uri', asText(p, first)), type: TEXT }
  if (name === 'JSON.parse') p.refuse(DUORYN.type('`any`'))
  if (name === 'Object.keys') return keysOf(p, there(p, first))
  if (name === 'Object.values') return valuesOf(p, there(p, first))
  const [same, own] = [SAME[name], OWN[name]]
  if (same) return { code: `${same}(${numeric(p, first)})`, type: NUMBER }
  if (own) return { code: p.js(own, numeric(p, first)), type: NUMBER }
  if (name === 'Number.isInteger') return flag(p.js('js_integer', numeric(p, first)))
  if (name === 'Math.max' || name === 'Math.min') {
    const helper = name === 'Math.max' ? 'js_max' : 'js_min'
    const all = given.map((code) => numeric(p, code))
    return { code: all.reduce((a, b) => p.js(helper, a, b)), type: NUMBER }
  }
  return p.refuse(DUORYN.builtin(`${name}()`))
}

function call(p: Printer, { to, args, at }: Of<'call'>): Code {
  const { name, params, gives, throws, own } = p.around.called(to, at)
  // What a function gives is made of its arguments, of constants and of what it makes itself.
  let isMade = true
  const given = params.map((type, i) => {
    const arg = args[i]
    if (arg) {
      const value = p.value(arg, type)
      isMade &&= made(value)
      return p.fit(value, type)
    }
    return missing(type) ? p.none(type) : p.refuse(DUORYN.mayBeMissing(typeText(type)), at)
  })
  p.here = at
  if (p.tries && p.around.recurses(to)) p.refuse(DUORYN.triedRecursion())
  const code = `${name}(${given.join(', ')})`
  return { code: throws ? p.risky(code) : code, type: gives, made: isMade, own }
}
