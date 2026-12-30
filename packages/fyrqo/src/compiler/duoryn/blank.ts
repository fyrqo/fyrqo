/**
 * What an empty text says where Duoryn has the HTML of an element: that there is none. Whether it was left out, `null` or
 * another value that counts as false depends on where it comes from, which is followed from there to who asks.
 */
import { present, same, type Type } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'

/** From sure to vague: `undefined` alone, `null` as well, or anything that shows nothing and counts as false. */
const BLANKS = ['undefined', 'null', 'false'] as const
export type Blank = (typeof BLANKS)[number]

/** What it says when it may be one of these. `undefined`: nothing, as one of them counts as true and shows nothing. */
export function blankOfAll(...all: readonly (Blank | undefined)[]): Blank | undefined {
  const places = all.map((one) => (one ? BLANKS.indexOf(one) : -1))
  return places.includes(-1) ? undefined : BLANKS[Math.max(0, ...places)]
}

/** What the empty text says that `code` becomes as an element. */
export function blankOf({ type, blank }: Code): Blank | undefined {
  if (type.is === 'markup') return blank
  if (type.is === 'never') return 'undefined'
  if (type.is === 'nothing') return type.empty === 'undefined' ? 'undefined' : 'null'
  // `true` shows nothing, and `0` shows something.
  return present(type).is === 'text' ? 'false' : undefined
}

/** What the items of a list or a table are, or `undefined` for another value. */
const itemOf = (type: Type): Type | undefined =>
  type.is === 'list' || type.is === 'table' || type.is === 'keyed' ? type.of : undefined

/** Whether it is an element, or a list or a table of them. */
export const hasBlanks = (type: Type): boolean =>
  type.is === 'markup' || itemOf(present(type))?.is === 'markup'

/** What the empty text says that `code` becomes in a place of the type `to`, or an item of it in a list or a table. */
export function blankAs(to: Type, { type, blank }: Code): Blank | undefined {
  const from = present(type)
  const [wanted, item] = [itemOf(present(to)), itemOf(from)]
  if (!wanted) return present(to).is === 'markup' ? blankOf({ code: '', type, blank }) : undefined
  if (wanted.is !== 'markup') return undefined
  return from.is === 'never' ? 'undefined' : item && blankOf({ code: '', type: item, blank })
}

/** The same of a value that did not count as true. */
export function blankOfFalse(code: Code): Blank | undefined {
  const { type } = code
  if (type.is === 'markup' || type.is === 'nothing') return blankOf(code)
  if (type.is === 'maybe' && !SHOWN.test(present(type).is)) return 'null'
  return /^(text|flag)$/.test(present(type).is) ? 'false' : undefined
}

const SHOWN = /^(text|flag|number|big|mixed|markup|maybe)$/

/** What the elements in the fields of records say, and those of names. It only becomes more vague. */
export class Blanks {
  private readonly fields: { type: Type; name: string; blank: Blank | undefined }[] = []
  private readonly named = new Map<string, Blank | undefined>()
  /** Grows with all that is learned: code that was written before does not know of it. */
  learned = 0

  private entry(type: Type, name: string): { blank: Blank | undefined } | undefined {
    return this.fields.find((one) => one.name === name && same(one.type, type))
  }

  /** What the field `name` of a record of this `type` says. */
  in(type: Type, name: string): Blank | undefined {
    const known = this.entry(type, name)
    return known ? known.blank : 'undefined'
  }

  /** Notes that such a field, of the type `of`, gets `value`. Without one it is left out. */
  put(type: Type, name: string, of: Type, value: Code | undefined): void {
    if (value && hasBlanks(of)) this.adds(type, name, blankAs(of, value))
  }

  private adds(type: Type, name: string, blank: Blank | undefined): void {
    const known = this.entry(type, name)
    const all = blankOfAll(known ? known.blank : 'undefined', blank)
    if (all === this.in(type, name)) return
    if (known) known.blank = all
    else this.fields.push({ type, name, blank: all })
    this.learned++
  }

  /** What the variable or the constant `name` says, or what the function of this name gives. */
  of(name: string): Blank | undefined {
    return this.named.has(name) ? this.named.get(name) : 'undefined'
  }

  /** Notes that it may say `blank`. */
  notes(name: string, blank: Blank | undefined): void {
    const all = blankOfAll(this.of(name), blank)
    if (all === this.of(name)) return
    this.named.set(name, all)
    this.learned++
  }
}

/** `code` where something asks whether it is `asked`: of an element only what is known of an empty text says it. */
export const whether = (p: Printer, code: Code, asked?: 'null' | 'undefined'): Code =>
  code.type.is === 'markup' && (!asked || blankOfAll(code.blank, asked) !== asked)
    ? p.refuse(DUORYN.shownTruth())
    : code

/** The element `first`, or `second` where there is none. */
export function orElement(p: Printer, first: Code, second: Code): Code {
  const kept = p.fresh('left')
  const or = p.fit(second, first.type)
  return {
    code: p.block([`let ${kept} = ${first.code}`], `(if ${kept} != "" { ${kept} } else { ${or} })`),
    type: first.type,
    blank: blankOf(second),
  }
}
