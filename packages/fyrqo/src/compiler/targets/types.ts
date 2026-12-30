/** What a value always is, for a target that has types. `checker.ts` asks TypeScript for it. */

/** Which of the two a missing value is. `either`: it may be one or the other. */
export type Empty = 'null' | 'undefined' | 'either'

export type Type =
  | { readonly is: 'text' | 'number' | 'flag' }
  /** A `bigint`. */
  | { readonly is: 'big' }
  | MixedType
  /** A `Date`. */
  | { readonly is: 'date' }
  /** `Uint8Array` and `ArrayBuffer` */
  | { readonly is: 'bytes' }
  /** `CryptoKey` */
  | { readonly is: 'key' }
  /** The address of the request, a `URL`, and its `searchParams`. A program with types has no others. */
  | { readonly is: 'address' | 'search' }
  /** `Headers` that the code makes. */
  | { readonly is: 'headers' }
  /** The fields of a form that was sent, a `FormData`. One with files is the JavaScript's. */
  | { readonly is: 'form' }
  /** Never anything but missing. */
  | { readonly is: 'nothing'; readonly empty: Empty }
  | InstanceType
  | ListType
  /** A value, or none. One that may be `null` as well as `undefined` is a value that may be `null` in one that may be `undefined`. */
  | { readonly is: 'maybe'; readonly of: Type; readonly empty: Exclude<Empty, 'either'> }
  | RecordType
  | TableType
  | KeyedType
  /** What an endpoint answers. */
  | { readonly is: 'answer' }
  /** What the action of a page gives: an answer, or data for its page. */
  | { readonly is: 'acted' }
  /** What a page or a layout adds to a page. */
  | { readonly is: 'part' }
  /** What a hook gives: an answer, or what those after it get. */
  | { readonly is: 'passed' }
  /** The answer that an `after` hook lets go out. */
  | { readonly is: 'leaving' }
  /** What a page shows, as HTML: `JSX.Element`, of which `null` and `undefined` are a part. */
  | { readonly is: 'markup' }
  /** JSON that the program has only as its text: what `await answer.json()` gives. */
  | { readonly is: 'json' }
  /** What another server answered. */
  | { readonly is: 'received' }
  /** An error that was made, caught or given: an `Error`, or one of a class that extends it. */
  | { readonly is: 'error' }
  | FunctionType
  | ParamType
  /** No value at all: the item of `[]`, and what a function gives that always throws. */
  | { readonly is: 'never' }
  /** A type that no target has. `what` it is, for the message. */
  | { readonly is: 'unclear'; readonly what: string }

/** `places`: so many items are always there, as in a tuple whose items are all of one kind. */
export interface ListType {
  readonly is: 'list'
  readonly of: Type
  readonly places?: number
  /** It is `readonly`, so no code can change it. */
  readonly fixed?: true
}

/** An object with these fields, in the order that the type has them. `name`: the type's, when it has one. */
export interface RecordType {
  readonly is: 'record'
  readonly name: string | undefined
  /** Filled in after the type is made, as a record can hold others of its own kind. */
  readonly fields: Map<string, Type>
  /** The fields that are left out when they are missing, and never `undefined`: `note?: string`. */
  readonly leftOut?: Set<string>
  /** It is a list of so many items, which are of different types: the fields are its places. */
  readonly tuple?: true
}

/** An object of a class of the app, with these fields. More belongs to it, so it is no object to code that takes all of one. */
export interface InstanceType {
  readonly is: 'instance'
  readonly of: RecordType
}

/** An object that has values of one type by any names: `Record<string, V>`. */
export interface TableType {
  readonly is: 'table'
  readonly of: Type
}

/** A `Map`, or a `Set` whose keys have nothing beside them. */
export interface KeyedType {
  readonly is: 'keyed'
  readonly map: boolean
  readonly key: Type
  readonly of: Type
}

/** A function that is a value. `closed`: it takes or gives what no target has a type for, so nothing can call it. */
export interface FunctionType {
  readonly is: 'function'
  readonly params: readonly Type[]
  readonly gives: Type
  readonly closed?: true
  /** What it is when code gives it a list for its rest parameter, which a call itself does not. */
  readonly rests?: FunctionType
}

/** `T` in a function that has it as a type parameter. `sure`: it is not missing there. */
export interface ParamType {
  readonly is: 'param'
  readonly name: string
  /** The checker's number of it, as others may have the same name. */
  readonly id: number
  readonly sure?: true
}

/** The kinds that one value may be of. */
export type Kinds = 'text' | 'number' | 'flag' | 'big'

/** `string | number`, by its kinds in the order of `KINDS`. */
export interface MixedType {
  readonly is: 'mixed'
  readonly kinds: readonly Kinds[]
}

const KINDS: readonly Kinds[] = ['text', 'number', 'flag', 'big']

export const TEXT: Type = { is: 'text' }
export const NUMBER: Type = { is: 'number' }
export const FLAG: Type = { is: 'flag' }
export const BIG: Type = { is: 'big' }
export const DATE: Type = { is: 'date' }
export const BYTES: Type = { is: 'bytes' }
export const KEY: Type = { is: 'key' }
export const ADDRESS: Type = { is: 'address' }
export const SEARCH: Type = { is: 'search' }
export const HEADERS: Type = { is: 'headers' }
export const FORM: Type = { is: 'form' }
export const ANSWER: Type = { is: 'answer' }
export const ACTED: Type = { is: 'acted' }
export const PART: Type = { is: 'part' }
export const PASSED: Type = { is: 'passed' }
export const LEAVING: Type = { is: 'leaving' }
export const MARKUP: Type = { is: 'markup' }
export const JSON_TEXT: Type = { is: 'json' }
export const RECEIVED: Type = { is: 'received' }
export const NEVER: Type = { is: 'never' }
export const ERROR: Type = { is: 'error' }
export const unclear = (what: string): Type => ({ is: 'unclear', what })
export const listOf = (of: Type, places = 0): Type =>
  places ? { is: 'list', of, places } : { is: 'list', of }
export const tableOf = (of: Type): TableType => ({ is: 'table', of })
export const keyedOf = (map: boolean, key: Type, of: Type): KeyedType => ({
  is: 'keyed',
  map,
  key,
  of,
})
/** A list of just these items: where they are of one type, a list like others. */
export function tupleOf(items: readonly Type[]): ListType | RecordType {
  const all = items.reduce((a: Type | undefined, b) => a && join(a, b), NEVER)
  if (all) return { is: 'list', of: all, ...(items.length ? { places: items.length } : {}) }
  const fields = items.map((type, i) => [String(i), type] as const)
  return { is: 'record', name: undefined, fields: new Map(fields), tuple: true }
}
/** A list that no code can change. */
export const fixed = (type: Type): Type => (type.is === 'list' ? { ...type, fixed: true } : type)
export const nothing = (empty: Empty): Type => ({ is: 'nothing', empty })

const emptyOf = (a: Empty, b: Empty): Empty => (a === b ? a : 'either')

/** `of`, or missing. */
export function maybe(of: Type, empty: Empty): Type {
  if (of.is === 'never') return nothing(empty)
  if (of.is === 'markup') return of
  if (of.is === 'nothing') return { ...of, empty: emptyOf(of.empty, empty) }
  if (of.is === 'unclear') return of
  const [has, inner] = [missing(of), present(of)]
  const all = has ? emptyOf(has, empty) : empty
  if (all !== 'either') return { is: 'maybe', of: inner, empty: all }
  return { is: 'maybe', of: { is: 'maybe', of: inner, empty: 'null' }, empty: 'undefined' }
}

/** `type` without `null` and `undefined`. */
export const present = (type: Type): Type =>
  type.is === 'maybe' ? present(type.of) : type.is === 'nothing' ? NEVER : type

/** What is missing in `type`, or `undefined` when nothing is. */
export const missing = (type: Type): Empty | undefined =>
  type.is === 'maybe' && type.of.is === 'maybe'
    ? 'either'
    : type.is === 'maybe' || type.is === 'nothing'
      ? type.empty
      : undefined

/** Whether a value may be `undefined`: an object may be without a field of this type, and has none in JSON. */
export const mayLack = (type: Type): boolean => /^(undefined|either)$/.test(missing(type) ?? '')

/** Whether two types have the same values. Records do with the same fields in the same order, whatever their names. */
export function same(a: Type, b: Type, seen: readonly (readonly [Type, Type])[] = []): boolean {
  if (a === b || seen.some(([x, y]) => x === a && y === b)) return true
  if (a.is === 'list' && b.is === 'list') return same(a.of, b.of, seen)
  if (a.is === 'table' && b.is === 'table') return same(a.of, b.of, seen)
  if (a.is === 'instance' && b.is === 'instance') return same(a.of, b.of, seen)
  if (a.is === 'keyed' && b.is === 'keyed')
    return a.map === b.map && same(a.key, b.key, seen) && same(a.of, b.of, seen)
  if (a.is === 'maybe' && b.is === 'maybe') return a.empty === b.empty && same(a.of, b.of, seen)
  if (a.is === 'nothing' && b.is === 'nothing') return a.empty === b.empty
  if (a.is === 'function' && b.is === 'function')
    return (
      a.closed === b.closed &&
      a.params.length === b.params.length &&
      a.params.every((type, i) => same(type, b.params[i] ?? NEVER, seen)) &&
      same(a.gives, b.gives, seen)
    )
  if (a.is === 'record' && b.is === 'record') {
    const others = [...b.fields]
    const inside = [...seen, [a, b] as const]
    return (
      a.tuple === b.tuple &&
      a.fields.size === others.length &&
      [...a.fields].every(([name, type], i) => {
        const other = others[i]
        return other !== undefined && other[0] === name && same(type, other[1], inside)
      })
    )
  }
  if (a.is === 'mixed' && b.is === 'mixed') return a.kinds.join() === b.kinds.join()
  if (a.is === 'param' && b.is === 'param') return a.id === b.id && a.sure === b.sure
  return a.is === b.is && a.is !== 'unclear'
}

/** The pairs of types whose fields are being read on the way to these. */
type Seen = readonly (readonly [Type, Type])[]

/** The type that has the values of both, or `undefined` when no target has one. */
export function join(a: Type, b: Type, seen: Seen = [], anyOrder = false): Type | undefined {
  if (a.is === 'never') return b
  if (b.is === 'never') return a
  if (a.is === 'markup' || b.is === 'markup')
    return [a, b].every((type) => canShow(present(type))) ? MARKUP : undefined
  const [x, y] = [present(a), present(b)]
  const [p, q] = [missing(a), missing(b)]
  const of =
    x.is === 'list' && y.is === 'list'
      ? lists(x, y, seen, anyOrder)
      : x.is === 'never' || (y.is !== 'never' && same(x, y))
        ? y
        : y.is === 'never'
          ? x
          : x.is === 'record' && y.is === 'record'
            ? records(x, y, seen, anyOrder)
            : undefined
  if (!of) return undefined
  const empty = p && q ? emptyOf(p, q) : (p ?? q)
  return empty ? maybe(of, empty) : of
}

/** The kinds that a text, a number, a flag, a bigint or a mixed value is one of. None for others. */
export const kindsOf = (type: Type): readonly Kinds[] =>
  type.is === 'mixed' ? type.kinds : KINDS.filter((kind) => kind === type.is)

/** The type of a value that is of one or the other, also where the two have nothing in common. */
export function mix(a: Type, b: Type): Type | undefined {
  const both = join(a, b) ?? join(a, b, [], true)
  if (both) return both
  const [x, y] = [present(a), present(b)].map(kindsOf)
  if (!x?.length || !y?.length) return undefined
  const type: Type = {
    is: 'mixed',
    kinds: KINDS.filter((kind) => x.includes(kind) || y.includes(kind)),
  }
  const [p, q] = [missing(a), missing(b)]
  const empty = p && q ? emptyOf(p, q) : (p ?? q)
  return empty ? maybe(type, empty) : type
}

/** Whether a page can show a value of this type. */
const canShow = (type: Type): boolean =>
  type.is === 'list'
    ? canShow(present(type.of))
    : /^(markup|text|number|big|flag|mixed|never)$/.test(type.is)

/** The records whose fields are still being read: what they have in the end is not known. */
export const unread = new WeakSet<RecordType>()

/** The names of both, each in the order that it has them, or `undefined` when these are not the same. */
function inOneOrder(a: readonly string[], b: readonly string[]): readonly string[] | undefined {
  const all = [...a]
  let next = 0
  for (const name of b) {
    const at = all.indexOf(name)
    if (at >= 0 && at < next) return undefined
    if (at < 0) all.splice(next, 0, name)
    next = (at < 0 ? next : at) + 1
  }
  return all
}

/** The names of what an object of this type may have. `label?: undefined` is how TypeScript says that it has none. */
const namesOf = ({ fields }: RecordType): string[] =>
  [...fields].flatMap(([name, type]) =>
    type.is === 'nothing' && type.empty === 'undefined' ? [] : [name],
  )

/** Whether the field is there with a value or not at all. */
const isNeverUndefined = ({ fields, leftOut }: RecordType, name: string): boolean => {
  const type = fields.get(name)
  return !type || !mayLack(type) || leftOut?.has(name) === true
}

/** A record that has the fields of both. One that only one of them has may be missing. */
function records(
  a: RecordType,
  b: RecordType,
  seen: Seen,
  anyOrder: boolean,
): RecordType | undefined {
  if (unread.has(a) || unread.has(b) || seen.some(([x, y]) => x === a && y === b)) return undefined
  if (a.tuple !== b.tuple || (a.tuple && a.fields.size !== b.fields.size)) return undefined
  const [first, second] = [namesOf(a), namesOf(b)]
  const names = a.tuple
    ? [...a.fields.keys()]
    : (inOneOrder(first, second) ?? (anyOrder && [...new Set([...first, ...second])]))
  if (!names) return undefined
  const fields = new Map<string, Type>()
  const none = nothing('undefined')
  const leftOut = new Set<string>()
  for (const name of names) {
    const [x, y] = [a.fields.get(name) ?? none, b.fields.get(name) ?? none]
    const both = join(x, y, [...seen, [a, b]], anyOrder)
    if (!both) return undefined
    fields.set(name, both)
    if (mayLack(both) && [a, b].every((of) => isNeverUndefined(of, name))) leftOut.add(name)
  }
  return { is: 'record', name: undefined, fields, leftOut, ...(a.tuple ? { tuple: true } : {}) }
}

function lists(a: ListType, b: ListType, seen: Seen, anyOrder: boolean): Type | undefined {
  const of = join(a.of, b.of, seen, anyOrder)
  const both = of && listOf(of, Math.min(a.places ?? 0, b.places ?? 0))
  return a.fixed && b.fixed ? both && fixed(both) : both
}

/** What of `type` no target has, and in which field. */
export function unknownIn(type: Type, seen: readonly Type[] = []): string | undefined {
  if (seen.includes(type)) return undefined
  if (type.is === 'unclear') return type.what
  if (type.is === 'list' || type.is === 'table' || type.is === 'keyed')
    return unknownIn(type.of, seen)
  if (type.is === 'maybe' || type.is === 'instance') return unknownIn(type.of, seen)
  if (type.is !== 'record') return undefined
  for (const [name, field] of type.fields) {
    const what = unknownIn(field, [...seen, type])
    if (what) return what.endsWith(')') ? what : `${what} (the field \`${name}\` of an object)`
  }
  return undefined
}

/** Whether a value of this type is or may have such a one in it. */
export function holdsAny(type: Type, is: Type['is'], seen: readonly Type[] = []): boolean {
  if (type.is === is) return true
  if ('of' in type) return holdsAny(type.of, is, seen)
  if (type.is !== 'record' || seen.includes(type)) return false
  return [...type.fields.values()].some((field) => holdsAny(field, is, [...seen, type]))
}

/** Whether a value of this type may have a function in it, which no JSON has. */
export const holdsFunction = (type: Type): boolean => holdsAny(type, 'function')

/** `type` with the types `given` in the place of type parameters, by the number of each. */
export function instantiated(
  type: Type,
  given: ReadonlyMap<number, Type>,
  known = new Map<Type, Type>(),
): Type {
  const done = known.get(type)
  if (done) return done
  const of = (one: Type): Type => instantiated(one, given, known)
  switch (type.is) {
    case 'param': {
      const to = given.get(type.id) ?? type
      return type.sure ? present(to) : to
    }
    case 'maybe':
      return maybe(of(type.of), type.empty)
    case 'list':
    case 'table':
      return { ...type, of: of(type.of) }
    case 'keyed':
      return { ...type, key: of(type.key), of: of(type.of) }
    case 'instance': {
      const inner = of(type.of)
      return inner.is === 'record' ? { is: 'instance', of: inner } : type
    }
    case 'function': {
      const params = type.params.map(of)
      const gives = of(type.gives)
      return openOrClosed(params, gives, type.closed)
    }
    case 'record': {
      const record: RecordType = { ...type, fields: new Map() }
      // It is there before its fields are, which may lead back to it.
      known.set(type, record)
      for (const [name, field] of type.fields) record.fields.set(name, of(field))
      return record
    }
    default:
      return type
  }
}

/** A function that takes and gives these. Nothing can call one with a type that no target has. */
export function openOrClosed(params: readonly Type[], gives: Type, closed?: true): FunctionType {
  const isOpen = (one: Type): boolean => !unknownIn(one)
  if (!closed && [gives, ...params].every(isOpen)) return { is: 'function', params, gives }
  return { is: 'function', params: [], gives: nothing('undefined'), closed: true }
}

/** `type` as TypeScript writes it, for a message. */
export function typeText(type: Type): string {
  switch (type.is) {
    case 'text':
      return 'string'
    case 'flag':
      return 'boolean'
    case 'big':
      return 'bigint'
    case 'date':
      return 'Date'
    case 'bytes':
      return 'Uint8Array'
    case 'key':
      return 'CryptoKey'
    case 'address':
      return 'URL'
    case 'search':
      return 'URLSearchParams'
    case 'form':
      return 'FormData'
    case 'headers':
      return 'Headers'
    case 'mixed':
      return type.kinds.map((is) => typeText({ is })).join(' | ')
    case 'nothing':
      return type.empty === 'either' ? 'null | undefined' : type.empty
    case 'maybe':
      return `${typeText(type.of)} | ${typeText(nothing(type.empty))}`
    case 'list':
      return type.of.is === 'maybe' ? `(${typeText(type.of)})[]` : `${typeText(type.of)}[]`
    case 'record':
      if (type.tuple) return `[${[...type.fields.values()].map(typeText).join(', ')}]`
      return type.name ?? `{ ${[...type.fields.keys()].join(', ')} }`
    case 'instance':
      return type.of.name ?? 'an object of a class'
    case 'table':
      return `Record<string, ${typeText(type.of)}>`
    case 'keyed':
      return type.map
        ? `Map<${typeText(type.key)}, ${typeText(type.of)}>`
        : `Set<${typeText(type.key)}>`
    case 'markup':
      return 'JSX.Element'
    case 'json':
      return '`any`'
    case 'answer':
    case 'acted':
    case 'received':
      return 'Response'
    case 'function':
      return 'a function'
    case 'param':
      return type.name
    case 'error':
      return 'an error'
    case 'unclear':
      return type.what
    default:
      return type.is
  }
}
