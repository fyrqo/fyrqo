/** The expressions of the form as Duoryn, each with its type. */

import type { Value } from '../targets/form.ts'
import type { Comparison } from '../targets/operators.ts'
import {
  BIG,
  type Empty,
  FLAG,
  holdsAny,
  JSON_TEXT,
  listOf,
  maybe,
  missing,
  NEVER,
  NUMBER,
  nothing,
  present,
  same,
  TEXT,
  type Type,
  typeText,
} from '../targets/types.ts'
import type { WebValue } from '../targets/web.ts'
import { addressPart, hrefOf } from './addresses.ts'
import { answerPart } from './after.ts'
import { bigLiteral, bigOf, bigOrder } from './big.ts'
import { blankAs, blankOf, blankOfAll, blankOfFalse, orElement, whether } from './blank.ts'
import { boundValue } from './bound.ts'
import { builtin } from './builtins.ts'
import { bytesPart } from './bytes.ts'
import { apply, call, lifted } from './calls.ts'
import { claimed, sure } from './claimed.ts'
import { type Code, NOTHING, unread } from './code.ts'
import { dateMethod, dateOf, dateSet } from './dates.ts'
import { each } from './each.ts'
import { carries, errorPart, isOwn, madeError } from './failures.ts'
import { formatted, localText } from './formats.ts'
import { perhaps } from './hooks.ts'
import { at0, item, iterated, list, spliced } from './items.ts'
import { jsonOfItem } from './json.ts'
import { entry, keyed, sizeOf } from './keyed.ts'
import { logged } from './log.ts'
import { component, flow, image, island, markup, regionValue } from './markup.ts'
import { method } from './methods.ts'
import { sameMixed, typeName } from './mixed.ts'
import { nameIn, PREFERENCES, text } from './names.ts'
import { itemsOf, originOf } from './origin.ts'
import { fetched, received, together } from './outside.ts'
import { part } from './page-shown.ts'
import { matching } from './patterns.ts'
import { isLetter, isPlain, lengthOf, letterOf, ordered, side } from './positions.ts'
import type { Printer } from './print.ts'
import { pairsOf, querySize } from './queries.ts'
import { fieldName } from './record-types.ts'
import { isIndex, record, restOf } from './records.ts'
import { answered, failure, requested } from './request.ts'
import { DUORYN } from './rules.ts'
import { passed, said } from './speech.ts'
import { bodyValue, statements } from './steps.ts'
import { math } from './sums.ts'
import { inside, looked } from './tables.ts'
import { texts } from './texts.ts'
import { web } from './web.ts'
import { literalNumber, wholeCompare, wholeNumber, wholeText } from './whole.ts'

export type Of<Op extends Value['op']> = Extract<Value, { op: Op }>

export const flag = (code: string): Code => ({ code, type: FLAG })

/** `test ? then : otherwise` */
function choice(p: Printer, value: Of<'choice'>, want: Type | undefined): Code {
  if (isMissing(p, value.test)) return p.value(value.otherwise, want)
  const test = p.shows(false, () => p.test(value.test))
  // What `catch` gives is always an error here, so the other side never runs.
  if (value.test.op === 'isError') return p.value(value.then, want)
  const [yes, no] = either(p, value.then, value.otherwise, want)
  // Where only the JSON counts, the two need no type in common. `undefined` has none.
  const hasJson = ({ type }: Code): boolean =>
    type.is !== 'never' && (missing(type) ?? 'null') === 'null'
  if (p.writesJson && hasJson(yes) && hasJson(no) && !same(yes.type, no.type)) {
    const [then, otherwise] = [jsonOfItem(p, yes), jsonOfItem(p, no)]
    const code = `(if ${test} { ${then} } else { ${otherwise} })`
    return { code, type: JSON_TEXT, made: true, own: true }
  }
  const type = p.both(yes.type, no.type)
  const code = `(if ${test} { ${p.fit(yes, type)} } else { ${p.fit(no, type)} })`
  return { code, type, ...originOf(yes, no), blank: blankOfAll(blankOf(yes), blankOf(no)) }
}

/** `value` as Duoryn. `want`: the type that it should have, which what it is alone may not say. */
export function written(p: Printer, value: Value, want: Type | undefined): Code {
  switch (value.op) {
    case 'undefined':
    case 'null':
      // Beside the other of the two, nothing would tell which it is.
      return want?.is === 'maybe' && missing(want) === 'either'
        ? { code: p.fit({ code: NOTHING, type: nothing(value.op) }, want), type: want }
        : { code: NOTHING, type: nothing(value.op) }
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
    case 'choice':
      return choice(p, value, want)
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
      return builtin(p, value, want)
    case 'call':
      return call(p, value)
    case 'default':
      return withDefault(p, value, want)
    case 'fields':
      return there(p, p.value(value.value))
    case 'markup':
      return markup(p, value)
    case 'image':
      return image(p, value)
    case 'component':
      return component(p, value)
    case 'island':
      return island(p, value)
    case 'part':
      return part(p, value)
    case 'shown':
    case 'rows':
      return flow(p, value)
    case 'region':
      return regionValue(p, value, want)
    case 'items': {
      const code = p.value(value.value)
      // Each place of it is a field.
      return code.type.is === 'record' && code.type.tuple ? there(p, code) : iterated(p, code)
    }
    case 'rest':
      return restOf(p, value)
    case 'spliced':
      return spliced(p, value)
    case 'texts':
      return texts(p, value)
    case 'dateSet':
      return dateSet(p, value)
    case 'caught':
      return p.held(value.name)
    case 'isError':
      // Whatever is thrown here is one.
      return p.value(value.value).type.is === 'error' ? flag('true') : p.refuse(DUORYN.errorValue())
    case 'clone': {
      // Every value is a copy. That of an object of a class is none of the class in JavaScript.
      const code = p.value(value.value, want)
      return holdsAny(code.type, 'instance') ? p.refuse(DUORYN.instance()) : code
    }
    case 'isOwn':
      return isOwn(p, value)
    case 'carries':
      return carries(p, value)
    case 'sort':
      return sort(p, value)
    case 'error':
      return madeError(p, value.error)
    case 'request':
      return requested(p, value)
    case 'refused':
      return p.refuse(value.why, value.at)
    case 'matching':
      return matching(p, value)
    case 'holds': {
      const code = p.value(value.value)
      return value.peeked ? code : p.narrowed(code, value.at, false)
    }
    default:
      return worked(p, value, want)
  }
}

/** The value of a signal of a store. */
function stored(p: Printer, { to, at }: Of<'stored'>): Code {
  const { name, gives, throws, speaks } = p.around.called(to, at)
  const call = `${name}(${passed(speaks, [])})`
  const code = { code: throws ? p.risky(call) : call, type: gives }
  return p.narrowed({ ...code, made: true, own: true }, at, false)
}

/** The same for what the functions of JavaScript, of Fyrqo and of the app give. */
function worked(
  p: Printer,
  value: Of<
    | 'date'
    | WebValue['op']
    | 'dateMethod'
    | 'unreached'
    | 'browser'
    | 'lost'
    | 'in'
    | 'keyed'
    | 'entry'
    | 'mostOf'
    | 'localText'
    | 'formatted'
    | 'bigint'
    | 'claimed'
    | 'sure'
    | 'function'
    | 'apply'
    | 'stored'
    | 'preference'
    | 'failure'
    | 'answer'
    | 'fetch'
    | 'bound'
    | 'together'
    | 'received'
    | 'spoken'
    | 'setCookie'
    | 'setSession'
    | 'setHeader'
    | 'sentHeader'
    | 'log'
    | 'rust'
  >,
  want: Type | undefined,
): Code {
  switch (value.op) {
    case 'date':
      return dateOf(p, value)
    case 'dateMethod':
      return dateMethod(p, value)
    case 'unreached':
      return { code: p.never(FLAG), type: NEVER }
    case 'browser': {
      if (!p.tries) throw value.error
      const code = p.risky(p.js('js_absent', text(value.name)))
      return { code, type: NEVER }
    }
    case 'lost':
      return p.lostValue(p.lost(value.error))
    case 'in':
      return inside(p, value)
    case 'keyed':
      return keyed(p, value, want)
    case 'grouped':
    case 'query':
    case 'asked':
    case 'address':
    case 'headers':
    case 'audit':
    case 'paged':
    case 'bytes':
    case 'randomId':
    case 'places':
      return web(p, value, want)
    case 'entry':
      return entry(p, value)
    case 'mostOf': {
      const all = p.as(value.of, listOf(NUMBER))
      return { code: p.js(`js_${value.way}_of`, all), type: NUMBER }
    }
    case 'localText':
      return localText(p, value)
    case 'formatted':
      return formatted(p, value)
    case 'bigint':
      p.here = value.at
      return typeof value.of === 'string' ? bigLiteral(p, value.of) : bigOf(p, p.value(value.of))
    case 'claimed':
      return claimed(p, value)
    case 'sure':
      return sure(p, p.value(value.value), value.at)
    case 'function':
      return lifted(p, value, want)
    case 'apply':
      return apply(p, value)
    case 'failure':
      return failure(value)
    case 'preference':
      return { code: `preferenceAsked(${PREFERENCES}, ${text(value.name)})`, type: TEXT }
    case 'stored':
      return stored(p, value)
    case 'answer':
      return answered(p, value)
    case 'together':
      return together(p, value, want)
    case 'fetch':
      return fetched(p, value)
    case 'bound':
      return boundValue(p, value, want)
    case 'received':
      return received(p, value, want)
    case 'spoken':
      return said(p, value)
    case 'setCookie':
    case 'setSession':
    case 'setHeader':
    case 'sentHeader':
      return p.refuse(DUORYN.builtin('the result of cookies.set(), session.set() or setHeader()'))
    case 'log':
      return logged(p, value)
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
    if (type.of.is === 'text') return { code: p.js('js_sorted', list.code), type, own: true }
    if (type.of.is !== 'number') return p.refuse(DUORYN.sortOrder())
    const one = p.fresh('item')
    const by = p.js('js_text_key', asText(p, { code: one, type: type.of }))
    return { code: `${list.code}.sortedBy(${one} => ${by})`, type, own: true }
  }
  const from = keys.at(-1)?.turned ? `${list.code}.reversed()` : list.code
  const code = [...keys]
    .reverse()
    .reduce((sorted, { item, takes, value, descending, compared }) => {
      const name = p.fresh(nameIn(takes, item, 'item'))
      const { risks } = p
      let isText = false
      const key = p.scoped(() => {
        p.hold(item, { code: name, type: type.of, ...originOf(list) })
        const before = statements(p, takes)
        const own = there(p, p.value(value))
        isText = compared && own.type.is === 'text'
        if (isText) return p.block(before, p.js('js_text_key', own.code))
        const by = numeric(p, own)
        // Without a `-0`, which equals `0` in JavaScript.
        return p.block(before, `(${descending ? `(-${by})` : by} + 0.0)`)
      })
      // How often JavaScript asks for it, and whether it does at all, depends on the engine.
      if (p.risks > risks) p.refuse(DUORYN.sortOrder(), at)
      // Items that are the same stay as they were.
      return isText && descending
        ? `${sorted}.reversed().sortedBy(${name} => ${key}).reversed()`
        : `${sorted}.sortedBy(${name} => ${key})`
    }, from)
  return { code, type, ...itemsOf(list) }
}

/** The value, once it is sure that it is there. */
export function there(p: Printer, code: Code): Code {
  if (missing(code.type)) p.refuse(DUORYN.mayBeMissing(typeText(code.type)))
  return code
}

/** Two values that one thing may have. An object that is written out takes its type from the other one. */
function either(p: Printer, a: Value, b: Value, want: Type | undefined): [Code, Code] {
  const side = (of: Value, like?: Type): Code =>
    p.side(
      // Where only the JSON counts, each is written as what it is alone.
      () => p.value(of, want ?? (like?.is === 'never' || p.writesJson ? undefined : like)),
      p.lostValue,
    )
  if (want || a.op !== 'record') {
    const first = side(a)
    return [first, side(b, present(first.type))]
  }
  const second = side(b)
  return [side(a, present(second.type)), second]
}

export function literal(p: Printer, value: string): string {
  if (/\p{Surrogate}/u.test(value)) p.refuse(DUORYN.halfCharacter())
  return text(value)
}

/** A constant that the JavaScript beside the program gave, or `fields` of it. */
export function given(
  p: Printer,
  path: string,
  fields: readonly string[],
  at: number,
): Code | undefined {
  const code = p.around.given(path, fields, at)
  return code && { ...code, code: p.cut(code.code) }
}

/** `CHAIN.name`: the program may have the text, and not all of `CHAIN`. */
function fieldGiven(p: Printer, value: Of<'field'>): Code | undefined {
  const fields: string[] = []
  let of: Value = value
  for (; of.op === 'field'; of = of.of) fields.unshift(of.name)
  return of.op === 'name' && of.place.is === 'constant'
    ? given(p, of.place.path, fields, value.at)
    : undefined
}

export function name(p: Printer, { place, changes, at }: Of<'name'>): Code {
  switch (place.is) {
    case 'variable':
    case 'text':
    case 'number':
      return p.narrowed(p.held(place.name), at, changes)
    case 'constant':
      return p.narrowed(
        given(p, place.path, [], at) ?? p.around.constant(place.path, at),
        at,
        false,
      )
    case 'module':
      return p.refuse(DUORYN.state(), at)
  }
}

/* ------------------------------------------------------------ text */

/** `String(value)`. */
export function asText(p: Printer, from: Code): string {
  const { code, type, whole } = from
  switch (type.is) {
    case 'text':
      return code
    case 'number':
      return whole ? wholeText(whole) : p.js('js_number', code)
    case 'flag':
      return p.js('js_flag', code)
    case 'big':
      return `${code}.decimalText()`
    case 'error':
      return p.js('js_error_text', code)
    case 'mixed':
      return p.js('js_mixed_shown', code)
    case 'maybe':
      return p.which({ code, type }, (value) => asText(p, value), text(type.empty))
    case 'nothing':
      return p.after(code, text(emptyText(p, type.empty)))
    case 'address':
      return hrefOf(p, from)
    case 'search':
      return p.js('js_query_text', pairsOf(p, from))
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    default:
      return p.refuse(DUORYN.asText(typeText(type)))
  }
}

/** The code of `made` for one of two values, which need no type in common for that. */
export function eitherWay(p: Printer, value: Value, made: (code: Code) => string): string {
  if (value.op === 'choice') {
    const test = p.test(value.test)
    if (value.test.op === 'isError') return eitherWay(p, value.then, made)
    const side = (of: Value): string =>
      p.side(
        () => eitherWay(p, of, made),
        (lines) => made(p.lostValue(lines)),
      )
    return `(if ${test} { ${side(value.then)} } else { ${side(value.otherwise)} })`
  }
  if (value.op !== 'logical' || value.operator !== '??') return made(p.value(value))
  const first = whether(p, p.value(value.left))
  if (!missing(first.type)) return made(first)
  const second = eitherWay(p, value.right, made)
  if (first.type.is === 'nothing') return p.after(first.code, second)
  return p.match(first, made, second)
}

export const shownText = (p: Printer, value: Value): string =>
  eitherWay(p, value, (code) => asText(p, code))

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
  // `later - earlier`
  if (code.type.is === 'date') return code.code
  return code.type.is === 'number' ? code.code : p.refuse(DUORYN.numbersOnly(typeText(code.type)))
}

const ORDER = new Set<Comparison>(['<', '>', '<=', '>='])

function compare(p: Printer, { operator, left, right, at }: Of<'compare'>): Code {
  const loose = operator === '==' || operator === '!='
  const [a, b] = [side(p, left, right, loose), side(p, right, left, loose)]
  p.here = at
  const whole = wholeCompare(operator, a, b)
  if (whole) return flag(whole)
  const big = bigOrder(p, operator, a, b)
  if (big) return big
  if (ORDER.has(operator)) {
    if (present(a.type).is === 'text' && present(b.type).is === 'text')
      return flag(ordered(p, operator, a, b))
    return flag(`(${numeric(p, a)} ${operator} ${numeric(p, b)})`)
  }
  const equal = isLetter(a, right) ?? isLetter(b, left) ?? equals(p, a, b, loose)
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
    if (value.type.is === 'markup') {
      const isNull = !loose && missing(other.type) !== 'undefined'
      // One that may be `null` may be left out as well.
      if (isNull && whether(p, value, 'undefined')) return p.after(value.code, 'false')
      return `(${whether(p, value, loose ? 'null' : 'undefined').code} == "")`
    }
    if (value.type.is === 'maybe' && value.type.of.is === 'maybe' && !loose) {
      const empty = missing(other.type)
      if (empty === 'either') p.refuse(DUORYN.whichMissing())
      if (empty === 'undefined') return `${value.code}.isNone()`
      return p.which(value, ({ code }) => `${code}.isNone()`, 'false')
    }
    const both = missing(value.type) !== undefined && alike()
    if (value.type.is === 'maybe' && both) return `${p.maybe(value).code}.isNone()`
    return p.block(
      [value, other].flatMap(({ code }) => unread(code)),
      String(both),
    )
  }
  const [of, other] = [present(a.type), present(b.type)]
  if (!loose && (of.is === 'mixed' || other.is === 'mixed')) {
    if (x && y && !alike()) p.refuse(DUORYN.whichMissing())
    return sameMixed(p, a, b)
  }
  if (of.is !== other.is) p.refuse(DUORYN.otherKinds(typeText(a.type), typeText(b.type)))
  if (!/^(text|number|big|flag)$/.test(of.is)) p.refuse(DUORYN.identity())
  if (!loose && (x === 'either' || y === 'either' || (x && y && x !== y))) {
    const all = p.both(a.type, b.type)
    return `(${p.fit(a, all)} == ${p.fit(b, all)})`
  }
  const one = (code: Code, empty: Empty | undefined, against: Empty | undefined): string =>
    against && !empty ? `Some(${code.code})` : code.code
  return `(${one(p.maybe(a), x, y)} == ${one(p.maybe(b), y, x)})`
}

/** Whether a value counts as true. */
export function truth(p: Printer, { code, type, blank }: Code): string {
  switch (type.is) {
    case 'flag':
      return code
    case 'number':
      return p.js('js_true', code)
    case 'text':
      return `(${code} != "")`
    case 'big':
      return `(${code} != decimal(0))`
    case 'mixed':
      return p.js('js_mixed_true', code)
    case 'maybe':
      return /^(list|record|table|keyed|function|date|address|search|answer)$/.test(
        present(type).is,
      )
        ? `${p.maybe({ code, type }).code}.isSome()`
        : p.match({ code, type }, (value) => truth(p, value), 'false')
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    case 'markup':
      return blank ? `(${code} != "")` : p.refuse(DUORYN.shownTruth())
    case 'never':
      return p.fit({ code, type }, FLAG)
    default:
      return p.after(code, String(type.is !== 'nothing'))
  }
}

export function condition(p: Printer, value: Value): string {
  if (value.op === 'unary' && value.operator === '!') return `(!${p.test(value.value)})`
  const lost = (lines: readonly string[]): string =>
    p.block([`if true { ${lines.join('; ')} }`], 'false')
  if (value.op === 'lost') return lost(p.lost(value.error))
  if (value.op === 'logical' && value.operator !== '??')
    return `(${p.test(value.left)} ${value.operator} ${p.side(() => p.test(value.right), lost)})`
  return truth(p, perhaps(p, value))
}

function unary(p: Printer, { operator, value }: Of<'unary'>): Code {
  switch (operator) {
    case '!':
      return flag(`(!${p.test(value)})`)
    case '-':
      if (value.op === 'number') return literalNumber(-value.value)
      return negative(p, p.value(value))
    case '+':
      return { code: numeric(p, p.value(value)), type: NUMBER }
    case 'typeof':
      return value.op === 'function'
        ? { code: '"function"', type: TEXT }
        : typeName(p, p.value(value))
    default:
      return p.refuse(DUORYN.builtin(operator))
  }
}

const negative = (p: Printer, code: Code): Code =>
  code.type.is === 'big'
    ? { code: `(-${code.code})`, type: BIG }
    : { code: `(-${numeric(p, code)})`, type: NUMBER }

/** What `type` is when it does not count as true. */
const falsy = (type: Type): Type => {
  const of = present(type)
  const empty = missing(type)
  if (!/^(list|record|table|keyed)$/.test(of.is)) return type
  return empty ? nothing(empty) : NEVER
}

/** Whether `test` is the name of what is always `null` here, so that the side for another value never runs. */
export const isMissing = (p: Printer, test: Value): boolean =>
  test.op === 'name' && p.value(test).type.is === 'nothing'

function logical(p: Printer, { operator, left, right }: Of<'logical'>, want?: Type): Code {
  const first = perhaps(p, left, want)
  const side = (like: Type | undefined): Code => p.side(() => p.value(right, like), p.lostValue)
  if (operator === '??') {
    if (whether(p, first, 'null').type.is === 'markup') return orElement(p, first, side(want))
    if (!missing(first.type)) return first
    return orElse(p, first, side(want ?? present(first.type)))
  }
  // An object on the left of `&&` never gives itself, so it says nothing of the right.
  const like = operator === '&&' ? falsy(first.type) : present(first.type)
  const second = side(want ?? (like.is === 'nothing' ? undefined : like))
  if (first.type.is === 'flag' && second.type.is === 'flag')
    return flag(`(${first.code} ${operator} ${second.code})`)
  const kept = p.fresh('left')
  const before = [`let ${kept} = ${first.code}`]
  const test = truth(p, { ...first, code: kept, whole: undefined })
  if (operator === '||') {
    const type = p.both(present(first.type), second.type)
    const sure = p.sure({ code: kept, type: first.type })
    if (first.type.is === 'nothing') return { ...second, code: p.block(before, second.code) }
    const yes = p.fit({ code: sure, type: present(first.type) }, type)
    // What counts as true here has to show something, or an empty text would say that it is not there.
    const isSeen = blankOf(first) || present(first.type).is === 'number'
    return {
      code: p.block(before, `(if ${test} { ${yes} } else { ${p.fit(second, type)} })`),
      type,
      ...originOf(first, second),
      blank: isSeen ? blankOf(second) : undefined,
    }
  }
  const not = falsy(first.type)
  const type = p.both(not, second.type)
  // What always counts as true never gives itself.
  if (not.is === 'never') return { ...second, code: p.block(before, second.code) }
  const none = (empty: Empty): string => p.fit({ code: NOTHING, type: nothing(empty) }, type)
  // An object is not what makes it false, so it is `null` or `undefined`.
  const no =
    not.is === 'nothing' && not.empty === 'either' && first.type.is === 'maybe'
      ? p.which({ code: kept, type: first.type }, () => none('null'), none('undefined'))
      : p.fit({ code: kept, type: not }, type)
  const code = p.block(before, `(if ${test} { ${p.fit(second, type)} } else { ${no} })`)
  const blank = blankOfAll(blankOfFalse(first), blankOf(second))
  return { code, type, ...originOf(first, second), blank }
}

/** `first`, or `second` where it is missing. */
function orElse(p: Printer, first: Code, second: Code): Code {
  if (first.type.is === 'nothing') return { ...second, code: p.after(first.code, second.code) }
  const type = p.both(present(first.type), second.type)
  const code = p.match(first, (value) => p.fit(value, type), p.fit(second, type))
  const kept = blankOf({ ...first, type: present(first.type) })
  const blank = blankOfAll(kept, blankOf(second))
  return { code, type, ...originOf(first, second), blank }
}

/** `value`, and `or` in place of `undefined`, but not of `null`. */
function withDefault(p: Printer, { value, or }: Of<'default'>, want?: Type): Code {
  const first = perhaps(p, value, want)
  if (whether(p, first, 'undefined').type.is === 'markup')
    return orElement(p, first, p.value(or, want))
  const empty = missing(first.type)
  if (!empty || empty === 'null') return first
  const other = p.value(or, want ?? present(first.type))
  if (first.type.is !== 'maybe' || empty !== 'either') return orElse(p, first, other)
  const type = p.both(first.type.of, other.type)
  const code = p.which(first, (value) => p.fit(value, type), p.fit(other, type))
  return { code, type, ...originOf(first, other) }
}

/* ------------------------------------------------------------ lists and records */

export function field(p: Printer, value: Of<'field'>): Code {
  const ready = fieldGiven(p, value)
  if (ready) return ready
  const { of, name, at } = value
  const on = p.value(of)
  p.here = at
  const place = on.each?.[Number(name)]
  if (place) return place
  there(p, on)
  const { code, type } = on
  if (type.is === 'error') return errorPart(p, code, name, at)
  if (type.is === 'list') {
    if (name === 'length') return wholeNumber(`${code}.len`)
    if (isIndex(name)) return at0(p, on, literalNumber(Number(name)))
  }
  if (type.is === 'text' && name === 'length') return lengthOf(p, on)
  if (type.is === 'keyed' && name === 'size') return sizeOf(on)
  if (type.is === 'search' && name === 'size') return querySize(p, on)
  if (type.is === 'text' && isIndex(name))
    return letterOf(p, on, literalNumber(Number(name)), false)
  if (type.is === 'unclear') p.refuse(DUORYN.type(type.what))
  if (type.is === 'address') return addressPart(p, on, name)
  if (type.is === 'bytes') return bytesPart(p, on, name)
  if (type.is === 'answer' && (name === 'status' || name === 'ok')) return answerPart(on.code, name)
  if (type.is === 'received') p.refuse(DUORYN.fetchAnswer())
  if (type.is === 'table') return looked(p, on, type, { written: name })
  if (type.is === 'record' && type.tuple && name === 'length')
    return wholeNumber(p.after(code, String(type.fields.size)))
  const own = type.is === 'instance' ? type.of : type
  const has = own.is === 'record' ? own.fields.get(name) : undefined
  if (!has) return p.refuse(DUORYN.method(name))
  const blank = p.around.blanks.in(own, name)
  const read = { code: `${code}.${fieldName(name)}`, type: has, ...originOf(on), blank }
  // In a pattern, TypeScript says what the variable holds, after the default.
  return of.op === 'helper' ? read : p.narrowed(read, at, false)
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
  const none = p.fit({ code: NOTHING, type: nothing('undefined') }, type)
  const code = found.reduceRight(
    (inside, { from, name }) =>
      `(match ${from.code} { Some(${name}) { ${inside} } None { ${none} } })`,
    p.fit(last, type),
  )
  return { code, type, ...originOf(last), blank: blankAs(type, last) }
}

/** What stands before a `?.`. */
function tested(p: Printer, { value, label }: Of<'maybe'>): Code {
  const from = p.maybe(perhaps(p, value))
  if (!missing(from.type)) return from
  if (from.type.is === 'nothing') p.refuse(DUORYN.unfinished())
  const name = p.fresh('some')
  const chained = p.chains.find((c) => c.label === label) ?? p.refuse(DUORYN.unfinished())
  chained.found.push({ from, name })
  return { ...from, code: name, type: present(from.type) }
}

/* ------------------------------------------------------------ calls */
