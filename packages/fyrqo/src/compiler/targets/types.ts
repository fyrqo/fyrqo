/** What a value always is, for a target that has types. `checker.ts` asks TypeScript for it. */

/** Which of the two a missing value is. `either`: nobody knows which. */
export type Empty = 'null' | 'undefined' | 'either'

export type Type =
  | { readonly is: 'text' | 'number' | 'flag' }
  /** Never anything but missing. */
  | { readonly is: 'nothing'; readonly empty: Empty }
  | { readonly is: 'list'; readonly of: Type }
  | { readonly is: 'maybe'; readonly of: Type; readonly empty: Empty }
  | RecordType
  /** What an endpoint answers. */
  | { readonly is: 'answer' }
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
  /** No value at all: the item of `[]`, and what a function gives that always throws. */
  | { readonly is: 'never' }
  /** A type that no target has. `what` it is, for the message. */
  | { readonly is: 'unclear'; readonly what: string }

/** An object with these fields, in the order that the type has them. `name`: the type's, when it has one. */
export interface RecordType {
  readonly is: 'record'
  readonly name: string | undefined
  /** Filled in after the type is made, as a record can hold others of its own kind. */
  readonly fields: Map<string, Type>
}

export const TEXT: Type = { is: 'text' }
export const NUMBER: Type = { is: 'number' }
export const FLAG: Type = { is: 'flag' }
export const ANSWER: Type = { is: 'answer' }
export const PART: Type = { is: 'part' }
export const PASSED: Type = { is: 'passed' }
export const LEAVING: Type = { is: 'leaving' }
export const MARKUP: Type = { is: 'markup' }
export const JSON_TEXT: Type = { is: 'json' }
export const RECEIVED: Type = { is: 'received' }
export const NEVER: Type = { is: 'never' }
export const unclear = (what: string): Type => ({ is: 'unclear', what })
export const listOf = (of: Type): Type => ({ is: 'list', of })
export const nothing = (empty: Empty): Type => ({ is: 'nothing', empty })

const emptyOf = (a: Empty, b: Empty): Empty => (a === b ? a : 'either')

/** `of`, or missing. */
export function maybe(of: Type, empty: Empty): Type {
  if (of.is === 'never') return nothing(empty)
  if (of.is === 'markup') return of
  if (of.is === 'maybe' || of.is === 'nothing') return { ...of, empty: emptyOf(of.empty, empty) }
  return of.is === 'unclear' ? of : { is: 'maybe', of, empty }
}

/** `type` without `null` and `undefined`. */
export const present = (type: Type): Type =>
  type.is === 'maybe' ? type.of : type.is === 'nothing' ? NEVER : type

/** What is missing in `type`, or `undefined` when nothing is. */
export const missing = (type: Type): Empty | undefined =>
  type.is === 'maybe' || type.is === 'nothing' ? type.empty : undefined

/** Whether two types have the same values. Records do with the same fields in the same order, whatever their names. */
export function same(a: Type, b: Type, seen: readonly (readonly [Type, Type])[] = []): boolean {
  if (a === b || seen.some(([x, y]) => x === a && y === b)) return true
  if (a.is === 'list' && b.is === 'list') return same(a.of, b.of, seen)
  if (a.is === 'maybe' && b.is === 'maybe') return a.empty === b.empty && same(a.of, b.of, seen)
  if (a.is === 'nothing' && b.is === 'nothing') return a.empty === b.empty
  if (a.is === 'record' && b.is === 'record') {
    const others = [...b.fields]
    const inside = [...seen, [a, b] as const]
    return (
      a.fields.size === others.length &&
      [...a.fields].every(([name, type], i) => {
        const other = others[i]
        return other !== undefined && other[0] === name && same(type, other[1], inside)
      })
    )
  }
  return a.is === b.is && a.is !== 'unclear'
}

/** The type that has the values of both, or `undefined` when no target has one. */
export function join(a: Type, b: Type): Type | undefined {
  if (a.is === 'never') return b
  if (b.is === 'never') return a
  if (a.is === 'markup' || b.is === 'markup')
    return [a, b].every((type) => canShow(present(type))) ? MARKUP : undefined
  const [x, y] = [present(a), present(b)]
  const [p, q] = [missing(a), missing(b)]
  const of =
    x.is === 'list' && y.is === 'list'
      ? lists(x.of, y.of)
      : x.is === 'never' || (y.is !== 'never' && same(x, y))
        ? y
        : y.is === 'never'
          ? x
          : undefined
  if (!of) return undefined
  const empty = p && q ? emptyOf(p, q) : (p ?? q)
  return empty ? maybe(of, empty) : of
}

/** Whether a page can show a value of this type. */
const canShow = (type: Type): boolean =>
  type.is === 'list' ? canShow(present(type.of)) : /^(markup|text|number|flag|never)$/.test(type.is)

function lists(a: Type, b: Type): Type | undefined {
  const of = join(a, b)
  return of && listOf(of)
}

/** Why no target has a value like this inside of a list or a record. */
function unknownInside(type: Type, seen: readonly Type[]): string | undefined {
  if (type.is === 'nothing') return 'a value that is always missing'
  return missing(type) === 'either' ? 'both `null` and `undefined`' : unknownIn(type, seen)
}

/** What of `type` no target has, and in which field. */
export function unknownIn(type: Type, seen: readonly Type[] = []): string | undefined {
  if (seen.includes(type)) return undefined
  if (type.is === 'unclear') return type.what
  if (type.is === 'list') return unknownInside(type.of, seen)
  if (type.is === 'maybe') return unknownIn(type.of, seen)
  if (type.is !== 'record') return undefined
  for (const [name, field] of type.fields) {
    const what = unknownInside(field, [...seen, type])
    if (what) return what.endsWith(')') ? what : `${what} (the field \`${name}\` of an object)`
  }
  return undefined
}

/** `type` as TypeScript writes it, for a message. */
export function typeText(type: Type): string {
  switch (type.is) {
    case 'text':
      return 'string'
    case 'flag':
      return 'boolean'
    case 'nothing':
      return type.empty === 'either' ? 'null | undefined' : type.empty
    case 'maybe':
      return `${typeText(type.of)} | ${typeText(nothing(type.empty))}`
    case 'list':
      return type.of.is === 'maybe' ? `(${typeText(type.of)})[]` : `${typeText(type.of)}[]`
    case 'record':
      return type.name ?? `{ ${[...type.fields.keys()].join(', ')} }`
    case 'markup':
      return 'JSX.Element'
    case 'json':
      return '`any`'
    case 'received':
      return 'Response'
    case 'unclear':
      return type.what
    default:
      return type.is
  }
}
