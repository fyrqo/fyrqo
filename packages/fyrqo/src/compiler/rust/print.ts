/** Writes the form between TypeScript and a target (`targets/form.ts`) as Rust. */

import type {
  Body,
  Call,
  Ending,
  Failure,
  Field,
  Item,
  On,
  Place,
  Reason,
  RecordPart,
  Step,
  Value,
} from '../targets/form.ts'
import { METHODS, type Method } from '../targets/methods.ts'
import type { Assignment, Comparison, UnaryOperator } from '../targets/operators.ts'
import { EXIT } from './answers.ts'
import { builtin } from './builtins.ts'
import { changedHere, dropPart, setPart, sort, spliced } from './changes.ts'
import { markup } from './markup.ts'
import { rustMethod } from './methods.ts'
import { isBorrowed, isLent, reading } from './names.ts'
import { compared, counted, hasCounter, MATH, setNumber, truth, V } from './numbers.ts'

/** The marks that turn the direction of the text after them. `rustc` refuses them in a literal, as they can hide code. */
const TURNS = /[\u202a-\u202e\u2066-\u2069]/

/** A Rust string literal. */
export function rustStr(s: string): string {
  let out = '"'
  for (const ch of s) {
    const c = ch.codePointAt(0) as number
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (c < 0x20 || c === 0x7f || TURNS.test(ch)) out += `\\u{${c.toString(16)}}`
    else out += ch
  }
  return `${out}"`
}

/** A Rust float literal for a JS number. */
export function rustNum(n: number): string {
  if (Number.isNaN(n)) return 'f64::NAN'
  if (n === Number.POSITIVE_INFINITY) return 'f64::INFINITY'
  if (n === Number.NEGATIVE_INFINITY) return 'f64::NEG_INFINITY'
  const s = String(n)
  return /[.eE]/.test(s)
    ? s.includes('e') && !s.includes('.')
      ? s.replace('e', '.0e')
      : s
    : `${s}.0`
}

/** A value has room for a text of so many bytes. A longer one stays where the program has it, without a copy. */
const SHORT = 22

export const COMPARISONS: Readonly<Record<Comparison, string>> = {
  '===': 'fyrqo::js::strict_eq',
  '!==': '!fyrqo::js::strict_eq',
  '==': 'fyrqo::js::loose_eq',
  '!=': '!fyrqo::js::loose_eq',
  '<': 'fyrqo::js::lt',
  '>': 'fyrqo::js::gt',
  '<=': 'fyrqo::js::le',
  '>=': 'fyrqo::js::ge',
}

const list = (values: readonly Value[]): string => values.map(rust).join(', ')

/** Where what is read is a value of the reader's own, made for it. */
const MADE: ReadonlySet<Place['is']> = new Set(['module', 'number'])

export type Of<Op extends Value['op']> = Extract<Value, { op: Op }>

/** The walk for a target with types came to a place that knows Rust alone, with a value that only such a target has. */
export class NotInRust extends Error {
  override name = 'NotInRust'
  constructor(
    readonly what: string,
    readonly at?: number,
  ) {
    super(`The walk refuses \`${what}\` for Rust.`)
  }

  /** Runs `walk`, and says that the place is `at` where the value itself does not know it. */
  static placed<T>(at: number, walk: () => T): T {
    try {
      return walk()
    } catch (error) {
      if (!(error instanceof NotInRust) || error.at !== undefined) throw error
      throw new NotInRust(error.what, at)
    }
  }
}

/** What only a target with types has. */
type TypedOnly =
  | 'component'
  | 'image'
  | 'island'
  | 'part'
  | 'shown'
  | 'rows'
  | 'region'
  | 'log'
  | 'request'
  | 'stored'
  | 'preference'
  | 'failure'
  | 'refused'
  | 'function'
  | 'apply'
  | 'bigint'
  | 'localText'
  | 'formatted'
  | 'keyed'
  | 'query'
  | 'asked'
  | 'address'
  | 'headers'
  | 'audit'
  | 'paged'
  | 'browser'
  | 'lost'
  | 'entry'
  | 'sure'
  | 'claimed'
  | 'holds'
  | 'matching'
  | 'answer'
  | 'setCookie'
  | 'setSession'
  | 'setHeader'
  | 'sentHeader'
  | 'together'
  | 'fetch'
  | 'bound'
  | 'received'
  | 'spoken'

/** The functions of `js/globals.rs`. */
const GLOBALS = 'fyrqo::js::globals'
const DATES = 'fyrqo::js::dates'
const HASHES = 'fyrqo::js::hashes'

/** An expression that gives a `fyrqo::Value`. */
export function rust(value: Value): string {
  switch (value.op) {
    case 'rust':
      return value.code
    case 'unreached':
    case 'undefined':
      return `${V}::Undefined`
    case 'null':
      return `${V}::Null`
    case 'boolean':
      return `${V}::Bool(${value.value})`
    case 'number':
      return `${V}::Number(${rustNum(value.value)})`
    case 'text':
      return `${V}::${value.value.length > SHORT ? 'fixed' : 'str'}(${rustStr(value.value)})`
    case 'template':
      return `fyrqo::js::template(&[${value.texts.map(rustStr).join(', ')}], &[${list(value.values)}])`
    case 'math':
      if (hasCounter(value)) return `${V}::Number(${counted(value)})`
      return `fyrqo::js::${MATH[value.operator]}(&${rust(value.left)}, &${rust(value.right)})`
    case 'compare':
      return `${V}::Bool(${compared(value)})`
    case 'unary':
      if (value.operator === '-' && hasCounter(value)) return `${V}::Number(${counted(value)})`
      return unary(value.operator, rust(value.value))
    case 'logical':
      return logical(value)
    case 'choice':
      if (hasCounter(value)) return `${V}::Number(${counted(value)})`
      return `if ${truth(value.test)} { ${rust(value.then)} } else { ${rust(value.otherwise)} }`
    case 'list':
      return array(value.items)
    case 'record':
      return object(value.parts)
    case 'name':
      return `${reading(value.place)}${MADE.has(value.place.is) ? '' : '.clone()'}`
    case 'helper':
      return value.last ? value.name : `${value.name}.clone()`
    case 'position':
      return `${V}::from(${value.name})`
    case 'field':
      return field(value)
    case 'item': {
      const there = lent(value)
      if (there) return `${there}.clone()`
      const { code } = receiver(value.of)
      const key = rust(value.index)
      if (value.items) return `${value.items}.any(&${key})?`
      return value.known ? `${code}.index(&${key})` : `${code}.read_at(&${key})?`
    }
    case 'chain':
      return `'${value.label}: { ${rust(value.value)} }`
    case 'maybe':
      return receiver(value).code
    case 'method':
      return method(value)
    case 'each':
      return each(value)
    case 'body':
      return `'${value.label}: { ${block(value.steps)} #[allow(unreachable_code)] ${V}::Undefined }`
    case 'builtin':
      return builtin(value.name, value.args.map(rust), value.known)
    case 'call':
      return `${called(value)}?`
    case 'default':
      return `{ let v = ${rust(value.value)}; if matches!(v, ${V}::Undefined) { ${rust(value.or)} } else { v } }`
    case 'fields':
      return `fyrqo::js::fields_of(${rust(value.value)}, ${rustStr(value.shown)})?`
    case 'rest':
      return `fyrqo::js::omit(&${value.name}, &[${value.names.map(rustStr).join(', ')}])`
    case 'items':
      return iterable(rust(value.value))
    case 'error':
      return `fyrqo::answers::caught(${failure(value.error)})`
    case 'isError':
      return `fyrqo::answers::is_error(&${rust(value.value)})`
    case 'isOwn':
      return `fyrqo::answers::is_own(&${rust(value.value)}, ${rustStr(value.mark)})`
    case 'carries':
      return ownError(value)
    case 'caught':
      return `fyrqo::answers::caught(${value.name})`
    case 'markup':
      return markup(value.pieces)
    case 'bytes':
      return digest(value)
    case 'date':
      return time(value)
    case 'dateMethod':
      return dateMethod(value)
    case 'dateSet':
      return dateSet(value)
    case 'texts':
      return texts(value)
    case 'clone':
      return `${GLOBALS}::structured_clone(&${rust(value.value)})?`
    case 'in':
      return `${V}::Bool(${GLOBALS}::has_key(&${rust(value.key)}, &${rust(value.of)})?)`
    case 'randomId':
      return `${GLOBALS}::random_uuid()`
    case 'places':
      return `${GLOBALS}::places(&${rust(value.count)})?`
    case 'mostOf':
      return `fyrqo::js::math::${value.way}(${rust(value.of)}.items())`
    case 'sort':
      return sort(value)
    case 'spliced':
      return `{ let mut __list = ${rust(value.of)}; ${spliced('__list', value)} __list }`
    case 'grouped':
      if (value.map) throw new NotInRust('grouped', value.at)
      return `{ let ${value.list} = ${iterable(rust(value.of))}; ${GLOBALS}::grouped(&${value.list}, &${rust(value.names)}) }`
    default: {
      const op: TypedOnly = value.op
      throw new NotInRust(op, 'at' in value ? value.at : undefined)
    }
  }
}

/** `createHash('sha256').update(text).digest('hex')`, the only bytes that Rust has. */
function digest({ way, args: [of], at }: Of<'bytes'>): string {
  const as = { hex: 'Hex', base64: 'Base64', base64url: 'Base64Url' }[String(way)]
  if (!as || of?.op !== 'bytes' || (of.way !== 'digest' && of.way !== 'sealed'))
    throw new NotInRust('bytes', at)
  const args = of.args.map(rust)
  const key = of.way === 'sealed' ? `Some(&${args.shift()})` : 'None'
  return `${HASHES}::digest(${HASHES}::Hash::Sha${of.hash}, ${key}, &[${args.join(', ')}], ${HASHES}::As::${as})?`
}

/** The time of a date: `new Date(ms)`, `Date.UTC(2026, 0)`. */
function time({ way, args, at }: Of<'date'>): string {
  const given = args.map(rust)
  if (way === 'UTC') return `${DATES}::utc_of(&[${given.join(', ')}])`
  if (way === 'new' && given[0]) return `${DATES}::clipped(&${given[0]})`
  throw new NotInRust('date', at)
}

/** `date.setUTCDate(1)`: the time that the date has then. */
function dateSet({ of, name, args }: Of<'dateSet'>): string {
  const given = args.map(rust)
  if (name === 'setTime') return `${DATES}::clipped(&${given[0] ?? `${V}::Undefined`})`
  const part = `${DATES}::Part::${name.slice('setUTC'.length)}`
  return `${DATES}::set(&${rust(of)}, ${part}, &[${given.join(', ')}])`
}

/** `date.getUTCDay()` of a time. */
function dateMethod({ of, name }: Of<'dateMethod'>): string {
  const on = rust(of)
  if (name === 'getTime' || name === 'valueOf') return on
  if (name === 'toISOString') return `fyrqo::js::date_iso(&${on})?`
  return `${DATES}::part(&${on}, ${DATES}::Part::${name.slice('getUTC'.length)})`
}

/** `atob(text)`, `String.fromCharCode(97)`, `JSON.stringify(value, null, 2)` */
function texts({ way, args, at }: Of<'texts'>): string {
  const [on = `${V}::Undefined`, second] = args.map(rust)
  switch (way) {
    case 'atob':
    case 'btoa':
      return `${GLOBALS}::${way}(&${on})?`
    case 'decodeURI':
      return `${GLOBALS}::decode_uri(&${on})?`
    case 'decodeURIComponent':
      return `${GLOBALS}::decode_uri_component(&${on})?`
    case 'encodeURI':
      return `${GLOBALS}::encode_uri(&${on})`
    case 'fromCharCode':
      return `${GLOBALS}::from_char_codes(&${on})`
    case 'indented':
      return `${GLOBALS}::indented(&${on}, &${second ?? `${V}::str("")`}.to_js_string())`
    default:
      throw new NotInRust('texts', at)
  }
}

function unary(operator: UnaryOperator, value: string): string {
  switch (operator) {
    case '!':
      return `fyrqo::js::not(&${value})`
    case '-':
      return `fyrqo::js::neg(&${value})`
    case '+':
      return `fyrqo::js::number(&${value})`
    case 'void':
      return `{ let _ = ${value}; ${V}::Undefined }`
    case 'typeof':
      return `${V}::str(${value}.type_of())`
  }
}

function logical({ operator, left, right, name }: Of<'logical'>): string {
  const [first, second] = [rust(left), rust(right)]
  const test = operator === '??' ? 'is_nullish' : 'truthy'
  const [yes, no] = operator === '||' ? [name, second] : [second, name]
  return `{ let ${name} = ${first}; if ${name}.${test}() { ${yes} } else { ${no} } }`
}

export function array(items: readonly Item[]): string {
  if (!items.some(({ spread }) => spread))
    return `${V}::array(vec![${list(items.map(({ value }) => value))}])`
  const parts = items.map(({ spread, value }) =>
    spread
      ? `fyrqo::js::Item::Many(${iterable(rust(value))})`
      : `fyrqo::js::Item::One(${rust(value)})`,
  )
  return `fyrqo::js::spread_array(vec![${parts.join(', ')}])`
}

/**
 * What `for…of` and array spread read from a value: an array's items, or a string's code points. Never `items()`,
 * which is empty for a string: the loop would run zero times.
 */
export const iterable = (value: string): string => `fyrqo::js::iterable(&${value})?`

/** The name of a field that is written in the code: no object needs a copy of it. */
const fixedKey = (name: string): string => `fyrqo::js::Key::fixed(${rustStr(name)})`

/** From so many fields on the runtime looks one up by hash, and has them in a table for it. */
const MANY = 16

/** An object with these fields. What is made here again and again shares the names. */
export function record(fields: readonly { name: string; code: string }[]): string {
  const names = fields.map(({ name }) => name)
  const values = fields.map(({ code }) => code)
  if (names.length === 0 || names.length > MANY || new Set(names).size < names.length)
    return `${V}::fields(vec![${names.map((name, i) => `(${fixedKey(name)}, ${values[i]})`).join(', ')}])`
  const keys = `[fyrqo::js::Key; ${names.length}] = [${names.map(fixedKey).join(', ')}]`
  return `${V}::record({ static NAMES: ${keys}; &NAMES }, [${values.join(', ')}])`
}

const entry = ({ name, value }: Field): string => {
  const key = typeof name === 'string' ? fixedKey(name) : `${rust(name)}.to_js_string().into()`
  return `(${key}, ${rust(value)})`
}

function written(fields: readonly Field[]): string {
  const fixed = fields.flatMap(({ name, value }) =>
    typeof name === 'string' ? [{ name, code: rust(value) }] : [],
  )
  return fixed.length === fields.length
    ? record(fixed)
    : `${V}::fields(vec![${fields.map(entry).join(', ')}])`
}

function object(parts: readonly RecordPart[]): string {
  const [first, ...others] = parts
  if (!first) return `${V}::fields(vec![])`
  const groups = parts.map((part) => ('spread' in part ? rust(part.spread) : written(part.fields)))
  // `{ ...a }` is another object than `a`, and one whatever `a` is.
  const alone = others.length === 0 && 'fields' in first
  return alone ? groups.join('') : `fyrqo::js::merge(vec![${groups.join(', ')}])`
}

/** A value that a member is read from, or a method is called on. */
interface Receiver {
  code: string
  /** Something else keeps the value: a variable, a constant. Another value is the reader's own. */
  place?: boolean
  /** `code` gives a `&Value`, not a `Value`. */
  borrowed?: boolean
}

export const borrow = (on: Receiver): string => (on.borrowed ? on.code : `&${on.code}`)

/** The Rust of `value` to read something of it, which needs no copy of what a variable or a constant holds. */
export function receiver(value: Value): Receiver {
  if (value.op === 'helper') return { code: value.name, place: true }
  if (value.op === 'name') {
    const code = reading(value.place)
    if (isBorrowed(value.place)) return { code, place: true, borrowed: true }
    // What a `let` holds may change while a callback runs.
    if (!value.changes && value.place.is === 'variable') return { code, place: true }
  }
  if (value.op !== 'maybe') return { code: rust(value) }
  const { name, label } = value
  const on = receiver(value.value)
  const code = `({ let ${name} = ${on.place ? borrow(on) : on.code}; if ${name}.is_nullish() { break '${label} ${V}::Undefined; } ${name} })`
  return on.place ? { code, place: true, borrowed: true } : { code }
}

/**
 * A `&Value` of what `value` gives, without a copy, where something holds it already. It is there as long as the
 * statement it is in: an item that a loop reads, `item ?? 0`, a field, a variable that keeps its value.
 */
export function lent(value: Value): string | undefined {
  if (value.op === 'item' && value.items && hasCounter(value.index))
    return `${value.items}.at(${counted(value.index)}, &mut ${V}::Undefined)?`
  if (value.op === 'logical' && value.operator === '??' && value.right.op === 'number') {
    const first = lent(value.left)
    return first && `${first}.or(&${rust(value.right)})`
  }
  if (value.op === 'field' && !value.items && !/^(?:searchParams|length)$/.test(value.name)) {
    const of = lent(value.of)?.replace(/^&/, '') ?? receiver(value.of).code
    const read = `(${rustStr(value.name)}, &mut ${V}::Undefined)`
    return value.known ? `${of}.lend_of${read}` : `${of}.lend${read}?`
  }
  const on = value.op === 'name' ? receiver(value) : undefined
  return on?.place ? borrow(on) : undefined
}

/** A `&Value` of `value`, which is copied or made for it if nothing holds it. */
export const refer = (value: Value): string => lent(value) ?? `&${rust(value)}`

/** `value.name`. A value that may be missing is checked: `null` has no members, and reading one throws. */
function field({ of, known, name, items }: Of<'field'>): string {
  if (items) return `${items}.length()?`
  const on = receiver(of)
  // `searchParams` of a URL has no equivalent as a value: it throws, where `undefined` would hide it.
  if (name === 'searchParams') return `fyrqo::url::search_params_of(${borrow(on)})?`
  if (!known) return `${on.code}.read(${rustStr(name)})?`
  return name === 'length' ? `${on.code}.length()` : `${on.code}.get(${rustStr(name)})`
}

/** The value itself, once it is sure to have the method. A check borrows it. */
function checked(code: Receiver, { sure, shown }: On, { on: kinds }: Method): Receiver {
  if (sure) return code
  const allowed = kinds.map((kind) => `fyrqo::js::kind::${kind.toUpperCase()}`).join(' | ')
  return { code: `${code.code}.on(${allowed}, ${rustStr(shown)})?`, borrowed: true }
}

function method(of: Of<'method'>): string {
  const entry = rustMethod(of.name)
  if (!entry?.emit) throw new Error(`[fyrqo] The Rust build has no code for .${of.name}().`)
  return applied(of, entry, entry.emit)
}

/**
 * `value.method(a, b)`. JavaScript looks the method up, runs the arguments, and then calls it. `emit` writes the call on
 * the value, or with a reference to it.
 */
export function applied(
  { on, args, helpers }: Pick<Of<'method'>, 'on' | 'args' | 'helpers'>,
  entry: Method,
  emit: (value: string, args: readonly string[], ref: string) => string,
): string {
  const call = (value: Receiver, given: readonly string[]): string => {
    const sure = checked(value, on, entry)
    return emit(sure.code, given, borrow(sure))
  }
  const value = receiver(on.value)
  const given = args.map(rust)
  if (!helpers) return call(value, given)
  const there = on.known ? '' : `${helpers.on}.there(${rustStr(on.shown)})?;`
  const lets = helpers.args.map((n, i) => `let ${n} = ${given[i]};`).join(' ')
  return `{ let ${helpers.on} = ${value.place ? borrow(value) : value.code}; ${there} ${lets} ${call({ ...value, code: helpers.on }, helpers.args)} }`
}

/** The loop that a callback of an array method becomes. `list`: gives the array its name, before the loop. */
export function going({ way, on, helpers, takes }: Omit<Of<'each'>, 'gives' | 'start'>): {
  list: string
  loop: (inside: string) => string
} {
  const { list: arr, index: i, item } = helpers
  const value = receiver(on.value)
  // Borrowed or its own, the array stays for the loop. The check borrows it, so the value is named first.
  const named = value.place ? '' : `let ${arr} = ${value.code}; `
  const own = checked(value.place ? value : { ...value, code: arr }, on, METHODS[way])
  const list = on.sure && !value.place ? named : `${named}let ${arr} = ${borrow(own)};`
  const bind = taking(takes)
  return {
    list,
    loop: (inside) =>
      `for (${i}, ${item}) in ${arr}.items().iter().enumerate() { #[allow(unused_variables)] let ${i} = ${i}; ${bind} ${inside} }`,
  }
}

/** Array methods with callbacks become loops: no closures, `.await` works inside. */
function each(value: Of<'each'>): string {
  const { way, helpers, gives, start } = value
  const { out, index: i, item, total } = helpers
  const { list: recv, loop } = going(value)
  const body = rust(gives)
  /** A list of what the loop adds. */
  const collect = (inside: string): string =>
    `{ ${recv} let mut ${out} = Vec::${way === 'map' ? `with_capacity(${value.helpers.list}.items().len())` : 'new()'}; ${loop(inside)} ${V}::array(${out}) }`
  /** The first item that decides, or `or`. */
  const search = (not: '' | '!', found: string, or: string): string =>
    `'${out}: { ${recv} ${loop(`if ${not}(${body}).truthy() { break '${out} ${found}; }`)} ${or} }`
  switch (way) {
    case 'map':
      return collect(`${out}.push(${body});`)
    case 'flatMap':
      return collect(
        `match ${body} { ${V}::Array(a) => ${out}.extend(a.iter().cloned()), v => ${out}.push(v) }`,
      )
    case 'filter':
      return collect(`if (${body}).truthy() { ${out}.push(${item}.clone()); }`)
    case 'find':
      return search('', `${item}.clone()`, `${V}::Undefined`)
    case 'findIndex':
      return search('', `${V}::from(${i})`, `${V}::Number(-1.0)`)
    case 'some':
      return search('', `${V}::Bool(true)`, `${V}::Bool(false)`)
    case 'every':
      return search('!', `${V}::Bool(false)`, `${V}::Bool(true)`)
    case 'reduce':
      return `{ ${recv} let mut ${total} = ${start ? rust(start) : `${V}::Undefined`}; ${loop(`${total} = ${body};`)} ${total} }`
  }
}

/** A call of a function of the app, as the `Result` it gives: a value, or how it ended (`fyrqo::answers::Exit`). */
export const called = ({ to, args, waits }: Call): string =>
  `${to}(${list(args)})${waits ? '.await' : ''}`

/** The text of an error, which an argument that is left out or `undefined` leaves to the default. */
function reason({ value, sure, or }: Reason): string {
  if (!value) return `"${or}"`
  return sure ? `${rust(value)}.to_js_string()` : `fyrqo::js::text_or(&${rust(value)}, "${or}")`
}

const given = (value: Value | undefined): string => (value ? rust(value) : `${V}::Undefined`)

/** The arguments of `redirect(location, status)`, whose status is the usual one for `undefined` as well. */
export function redirectTo({ to, status }: Extract<Failure, { is: 'redirect' }>): string {
  const usual = 'fyrqo::defaults::REDIRECT_STATUS as u16'
  const code = status ? `fyrqo::js::status_or(&${rust(status)}, ${usual})` : usual
  return `&${given(to)}.to_js_string(), ${code}`
}

/** An error of a class of the app with its fields, before it has the name of its class. */
function ownError({ names, values, first, above }: Extract<Value, { op: 'carries' }>): string {
  const fields = values.map((one, i) => `(${rustStr(names[i] ?? '')}, ${rust(one)})`).join(', ')
  const says = first ? rust(first) : `${V}::Undefined`
  return `fyrqo::answers::${above ? 'extended' : 'made'}(&${says}, vec![${fields}])`
}

/** The `fyrqo::Error` of what is thrown. */
export function failure(error: Failure): string {
  switch (error.is) {
    case 'error':
      return `fyrqo::other(${reason(error.text)})`
    case 'answer':
      return `fyrqo::js::error(&${given(error.status)}, ${reason(error.text)})`
    case 'missing':
      return `fyrqo::error(404, ${reason(error.text)})`
    case 'redirect':
      return `fyrqo::redirect(${redirectTo(error)})`
    case 'own':
      return `fyrqo::answers::own(${rustStr(error.label)}, &[${error.marks.map(rustStr).join(', ')}], &${rust(error.text)})`
    case 'value':
      return `fyrqo::answers::thrown(&${rust(error.value)})`
    case 'call':
      return `fyrqo::answers::raised(${called(error.call)})`
  }
}

/** The `Result` of a function that returns `value`. */
function result(value: string, { from }: Ending): string {
  if (from === 'function') return `fyrqo::answers::given(${value})`
  return from === 'component' ? `fyrqo::answers::data_of(${value})` : `Ok(${value})`
}

/** `return value`. */
function returned(value: string, ending: Ending): string {
  switch (ending.from) {
    case 'body':
      return `break '${ending.label} ${value};`
    case 'try':
      return `return Ok(Some(${ending.response ? `Ok(${value})` : value}));`
    case 'hook':
      return `return Ok(fyrqo::app::Before::Next(${value}));`
    default:
      return `return ${result(value, ending)};`
  }
}

const isAt = (value: Value, { name }: Place & { is: 'variable' }): boolean =>
  value.op === 'name' && value.place.is === 'variable' && value.place.name === name

/** `place = value`, `place += value` and the like. */
function set(of: Extract<Step, { op: 'set' }>): string {
  const { place, operator, value } = of
  if (of.key !== undefined) return setPart(of, of.key)
  if (place.is === 'variable') {
    const changed = changedHere(place.name, value, (one) => isAt(one, place))
    if (changed !== undefined) return changed
  }
  if (place.is === 'number') return setNumber(place, operator, value)
  // The place is borrowed to add to it: its own value is read before.
  if (operator === '+' && place.is === 'variable')
    return `${place.name} += ${isAt(value, place) ? `&${rust(value)}` : refer(value)};`
  const v = rust(value)
  if (place.is === 'text') return `${place.name}.push(&${v});`
  if (place.is === 'module')
    return operator
      ? `${place.name}.update(${place.start}, ${calculates(operator)}, &${v});`
      : `${place.name}.set(${place.start}, ${v});`
  const name = reading(place)
  switch (operator) {
    case undefined:
      return `${name} = ${v};`
    case '??':
      return `if ${name}.is_nullish() { ${name} = ${v}; }`
    case '||':
      return `if !${name}.truthy() { ${name} = ${v}; }`
    case '&&':
      return `if ${name}.truthy() { ${name} = ${v}; }`
    default:
      return `${name} = ${calculates(operator)}(&${name}, &${v});`
  }
}

function calculates(operator: Assignment): string {
  if (operator === '??' || operator === '||' || operator === '&&')
    throw new Error(`[fyrqo] \`${operator}=\` calculates nothing.`)
  return `fyrqo::js::${operator === '++' ? 'increment' : MATH[operator]}`
}

/** `switch` in ECMAScript order: the tests first, then the bodies from the selected case on. */
function select({ value, cases, helpers }: Extract<Step, { op: 'switch' }>): string {
  const { value: d, label, from } = helpers
  const other = cases.findIndex(({ test }) => !test)
  const tests = cases.flatMap(({ test }, i) =>
    test ? [`if fyrqo::js::strict_eq(&${d}, &${rust(test)}) { ${i}usize } else `] : [],
  )
  const bodies = cases.map(
    ({ steps }, i) => ` if ${from} ${i === 0 ? '==' : '<='} ${i} { ${block(steps)} }`,
  )
  return `'${label}: { let ${d} = ${rust(value)}; let ${from}: usize = ${tests.join('')}{ ${other === -1 ? cases.length : other}usize };${bodies.join('')} }`
}

/**
 * `try { } catch (e) { } finally { }` in ECMAScript order: the body runs in a block whose errors are caught; on an
 * error the handler runs in its own block; then the finalizer runs with the pending completion, which applies last (a
 * `return` in the finalizer wins).
 */
function attempt(of: Extract<Step, { op: 'try' }>): string {
  const { result: t, error: err } = of.helpers
  const ty = of.response ? 'fyrqo::Result<fyrqo::Response>' : V
  /** A block that completes with `Ok(None)`, `Ok(Some(returned))` or `Err(exit)`: only what is thrown is caught. */
  const completion = (steps: readonly Step[]): string =>
    of.waits
      ? `(async { ${block(steps)} #[allow(unreachable_code)] Ok::<Option<${ty}>, ${EXIT}>(None) }).await`
      : `(|| -> fyrqo::Result<Option<${ty}>, ${EXIT}> { ${block(steps)} #[allow(unreachable_code)] Ok(None) })()`
  // The handler's block may be async: it can borrow the value of the error, not the error (it is not `Sync`).
  const handle = of.caught
    ? `let ${t} = match ${t} { Err(${EXIT}::Thrown(${err})) => { ${taking(of.caught.takes)} ${completion(of.caught.steps)} } done => done };`
    : ''
  const last = of.finally ? block(of.finally) : ''
  const { exit } = of
  const ways = exit?.ways.map((way, i) => `${i + 1} => { ${step(way)} }`).join(' ')
  const ended = exit ? `match ${exit.name} { ${ways} _ => {} }` : '{}'
  // A response is a `Result` already: an error it holds is caught by no `try` around.
  const answered = of.ending.from === 'try' ? 'return Ok(Some(__v));' : 'return __v;'
  const done = of.response ? answered : returned('__v', of.ending)
  return `${exit ? `let mut ${exit.name} = 0;` : ''}let ${t} = ${completion(of.steps)}; ${handle} ${last} match ${t} { Ok(Some(__v)) => { ${done} } Ok(None) => ${ended} Err(${err}) => { return Err(${err}.into()); } }`
}

const labelled = (label: string | undefined): string => (label === undefined ? '' : `'${label}: `)

/** A turn of the loop with this label, which a `continue` leaves for what runs after it. */
const turnOf = (label: string): string => `${label}_turn`

/** `while (test) { … }`, with what runs after each turn. */
function repeat({ label, test, steps, update }: Extract<Step, { op: 'while' }>): string {
  const endless = test.op === 'boolean' && test.value
  const turn = label !== undefined && update.length > 0 ? labelled(turnOf(label)) : ''
  const body = update.length > 0 ? `${turn}{ ${block(steps)} } ${block(update)}` : block(steps)
  return `${labelled(label)}${endless ? 'loop' : `while ${truth(test)}`} { ${body} }`
}

/** A statement. */
function step(of: Step): string {
  switch (of.op) {
    case 'rust':
      return of.code
    case 'let':
      if (of.place.is === 'text')
        return `let mut ${of.place.name} = fyrqo::js::Text::new(&${rust(of.value)});`
      return of.place.is === 'number'
        ? `let ${of.changes ? 'mut ' : ''}${of.place.name}: f64 = ${counted(of.value)};`
        : of.place.lent && isLent(of.value)
          ? `let ${of.place.name}: &${V} = ${of.value.name};`
          : `let ${of.changes ? 'mut ' : ''}${of.place.name}: ${V} = ${rust(of.value)};`
    case 'keep':
      if (isLent(of.value)) return `let ${of.name} = ${of.value.name};`
      return `let ${of.name} = ${rust(of.value)};${of.value.op === 'default' ? ' ' : ''}`
    case 'group':
      return taking(of.steps)
    case 'set':
      return set(of)
    case 'give':
    case 'lost':
    case 'enter':
    case 'view':
      throw new NotInRust(of.op, 'at' in of ? of.at : undefined)
    case 'drop':
      return dropPart(of)
    case 'do':
      return `let _ = ${rust(of.value)};`
    case 'if': {
      const otherwise = of.otherwise ? ` else { ${block(of.otherwise)} }` : ''
      return `if ${truth(of.test)} { ${block(of.then)} }${otherwise}`
    }
    case 'block':
      return `{ ${block(of.steps)} }`
    case 'loop': {
      const { list: arr, item, index } = of.helpers
      if (of.view) throw new NotInRust('view', of.at)
      // `list.forEach(…)`, a `return` of which ends the turn.
      if (index)
        return `{ let ${arr} = ${rust(of.over)}; ${arr}.on(fyrqo::js::kind::LIST, "forEach")?; for (${index}, ${item}) in ${arr}.items().iter().enumerate() { let _ = ${index}; ${taking(of.takes)} let _: ${V} = '${of.label}: { ${block(of.steps)} #[allow(unreachable_code)] ${V}::Undefined }; } }`
      return `{ let ${arr} = ${iterable(rust(of.over))}; ${labelled(of.label)}for ${item} in ${arr}.items().iter() { ${taking(of.takes)} { ${block(of.steps)} } } }`
    }
    case 'switch':
      return select(of)
    case 'leave':
      return `break '${of.label};`
    case 'while':
      return repeat(of)
    case 'exit':
      return `${of.name} = ${of.way}; return Ok(None);`
    case 'stop':
      return `break '${of.label};`
    case 'next':
      return of.updates ? `break '${turnOf(of.label)};` : `continue '${of.label};`
    case 'return':
      return returned(rust(of.value), of.ending)
    case 'throw': {
      // In a function of the app and in a `try`, an error is one of two ways to end.
      const two = of.ending.from === 'function' || of.ending.from === 'try'
      return `return Err(${failure(of.error)}${two ? '.into()' : ''});`
    }
    case 'try':
      return attempt(of)
  }
}

/** Statements that follow each other. */
export const block = (steps: readonly Step[]): string => steps.map(step).join('\n')

/** The `let`s of a pattern or of parameters. */
export const taking = (steps: readonly Step[]): string => steps.map(step).join('')

/**
 * The body of a function, after `binds`. One that calls others first asks whether the thread has stack left:
 * JavaScript throws a `RangeError` for a function that calls itself without an end, and Rust ends the process. The
 * defaults of its parameters run after that, as they may call it again.
 */
export function functionBody({ takes, does, calls }: Body): string {
  const code =
    'gives' in does
      ? result(rust(does.gives), does.ending)
      : `${block(does.steps)}\n#[allow(unreachable_code)] Ok(${V}::Undefined)`
  return `${calls ? 'fyrqo::stack::check()?; ' : ''}${taking(takes)} ${code}`
}
