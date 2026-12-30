/** Lists, and the fields and items of a value. */

import type { Item } from '../targets/form.ts'
import {
  JSON_TEXT,
  join,
  listOf,
  NEVER,
  present,
  TEXT,
  type Type,
  tupleOf,
} from '../targets/types.ts'
import { blankAs, blankOfAll } from './blank.ts'
import { byteList } from './bytes.ts'
import type { Code } from './code.ts'
import { headerList } from './headers.ts'
import { jsonOfItem } from './json.ts'
import { listed } from './keyed.ts'
import { itemsOf, originOf } from './origin.ts'
import { letterOf } from './positions.ts'
import type { Printer } from './print.ts'
import { pairList } from './queries.ts'
import { DUORYN } from './rules.ts'
import { chosen, looked } from './tables.ts'
import { asList, placeOf, tuple } from './tuples.ts'
import { numeric, type Of, there } from './values.ts'

/** What a spread, a pattern or a loop reads from a value. */
export function iterated(p: Printer, code: Code): Code {
  there(p, code)
  if (code.type.is === 'text')
    return { code: `${code.code}.chars()`, type: listOf(TEXT), own: true }
  if (code.type.is === 'list') return code
  const list = asList(p, code)
  if (list !== code) return list
  if (code.type.is === 'keyed') return listed(p, code)
  if (code.type.is === 'search') return pairList(p, code)
  if (code.type.is === 'headers') return headerList(p, code)
  if (code.type.is === 'bytes') return byteList(p, code)
  if (code.type.is === 'unclear') p.refuse(DUORYN.type(code.type.what))
  return p.refuse(DUORYN.unfinished())
}

/** One item of a list, or all of another one. */
export interface Part {
  readonly spread: boolean
  readonly code: Code
}

export function list(p: Printer, items: readonly Item[], want: Type | undefined): Code {
  // Where only the JSON counts, the items need no type in common.
  if (p.writesJson && !items.some(({ spread }) => spread)) {
    const each = items.map(({ value }) => jsonOfItem(p, p.value(value)))
    const code = each.length ? `("[" + ${each.join(' + "," + ')} + "]")` : '"[]"'
    return { code, type: JSON_TEXT, made: true, own: true }
  }
  const wanted = want && present(want)
  if (wanted?.is === 'record' && wanted.tuple && !items.some(({ spread }) => spread)) {
    const wants = [...wanted.fields.values()]
    const codes = items.map(({ value }, i) => p.value(value, wants[i]))
    return tuple(p, codes, wanted)
  }
  // `[]` on the other side of a choice says nothing of the items here.
  const of = wanted?.is === 'list' && wanted.of.is !== 'never' ? wanted.of : undefined
  // Without a type that is wanted, each item is taken for one like those before it.
  let like: Type | undefined = of
  const parts = items.map(({ spread, value }): Part => {
    // The objects of a list that has no type may each lack a field that others have.
    const want = value.op === 'record' ? of : like
    const code = spread ? p.value(value, like && listOf(like)) : p.value(value, want)
    const part = { spread, code: spread ? iterated(p, code) : code }
    like ??= itemType(part)
    return part
  })
  // Items of different types make a list whose places each have their own.
  if (!of && !parts.some(({ spread }) => spread)) {
    const all = tupleOf(parts.map(({ code }) => code.type))
    const codes = parts.map(({ code }) => code)
    if (all.is === 'record') return tuple(p, codes, all)
  }
  // Of a type that nobody wrote, the items know the order of the fields.
  const seen =
    of && isUnnamed(present(of))
      ? parts.map(itemType).reduce<Type | undefined>((a, b) => a && join(a, b), NEVER)
      : undefined
  return joined(p, parts, seen && seen.is !== 'never' ? seen : of)
}

const isUnnamed = (type: Type): boolean => type.is === 'record' && type.name === undefined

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
  if (groups.length === 0) return { code: p.empty(of), type, made: true, own: true }
  const code = groups.length === 1 ? groups.join('') : `(${groups.join(' + ')})`
  const origins = parts.map((part) => (part.spread ? itemsOf(part.code) : originOf(part.code)))
  const blanks = parts.map((part) => blankAs(part.spread ? type : of, part.code))
  const [made, own] = [origins.every((o) => o.made), origins.every((o) => o.own)]
  return { code, type, made, own, blank: blankOfAll(...blanks) }
}

/** What `list.splice(from, skip, ...items)` leaves in the list. */
export function spliced(p: Printer, { of, from, skip, items, at }: Of<'spliced'>): Code {
  const on = p.value(of)
  p.here = at
  there(p, on)
  if (on.type.is !== 'list') return p.refuse(DUORYN.method('splice'))
  const [all, start] = [p.fresh('all'), p.fresh('from')]
  const lines = [
    `let ${all} = ${on.code}`,
    `let ${start} = ${p.js('js_place', numeric(p, p.value(from)), `${all}.len`)}`,
  ]
  const end = p.fresh('to')
  // Without a second argument, all that follows is taken out.
  const gone = skip && p.js('js_within', numeric(p, p.value(skip)), `${all}.len - ${start}`)
  lines.push(`let ${end} = ${gone ? `${start} + ${gone}` : `${all}.len`}`)
  const part = (code: string): Part => ({ spread: true, code: { ...on, code } })
  const type = on.type.of
  const added = items.map(({ spread, value }): Part => {
    const code = spread ? iterated(p, p.value(value, on.type)) : p.value(value, type)
    return { spread, code }
  })
  const parts = [part(`${all}.slice(0, ${start})`), ...added, part(`${all}.slice(${end})`)]
  const made = joined(p, parts, type)
  return { ...made, code: p.block(lines, made.code) }
}

/* ------------------------------------------------------------ members */

/** The item at a position of a list, or nothing. */
export function at0(p: Printer, on: Code, index: Code): Code {
  const { code, type } = on
  const of = type.is === 'list' ? type.of : NEVER
  if (type.is === 'list' && index.whole && Number(index.whole) < (type.places ?? 0)) {
    p.typed(type)
    const item = p.js('js_sure', p.js('js_item', code, index.whole))
    return { code: item, type: of, ...originOf(on), blank: on.blank }
  }
  p.typed(type)
  const found = index.whole
    ? p.js('js_item', code, index.whole)
    : p.js('js_at', code, numeric(p, index))
  return { ...p.found(found, of), ...originOf(on), blank: on.blank }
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
  if (on.type.is === 'table') return looked(p, on, on.type, key)
  if (on.type.is === 'record' && on.type.tuple)
    return placeOf(p, on, on.type, Number(key.whole ?? Number.NaN))
  if (on.type.is === 'record') return chosen(p, on, on.type, key, at)
  if (on.type.is === 'bytes') return at0(p, byteList(p, on), key)
  if (on.type.is !== 'list') p.refuse(DUORYN.computedField())
  return at0(p, on, key)
}
