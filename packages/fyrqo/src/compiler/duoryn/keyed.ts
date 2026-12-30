/**
 * `Map` and `Set` in Duoryn. Both are a `Map<Text, V>` there, which has its keys in the same order: a number is a key by
 * its text, for which `-0` is `0` and `NaN` itself, as they are for JavaScript.
 */

import type { Step } from '../targets/form.ts'
import {
  FLAG,
  type KeyedType,
  keyedOf,
  listOf,
  NEVER,
  present,
  type Type,
  tupleOf,
  typeText,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { iterated } from './items.ts'
import { originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { posted, searched } from './request.ts'
import { DUORYN } from './rules.ts'
import { pair, pairType } from './tuples.ts'
import { type Of, there } from './values.ts'
import { wholeNumber } from './whole.ts'

/** A key as the text that stands for it. */
export function keyText(p: Printer, type: KeyedType, key: Code): string {
  const code = p.fit(key, type.key)
  if (type.key.is === 'text') return code
  return p.js(type.key.is === 'number' ? 'js_number' : 'js_flag', code)
}

/** The key that a text stands for. */
function keyOf(p: Printer, type: KeyedType, name: string): Code {
  const code =
    type.key.is === 'text'
      ? name
      : type.key.is === 'number'
        ? p.js('js_key_number', name)
        : `(${name} == "true")`
  return { code, type: type.key }
}

const emptyKeyed = (p: Printer, type: KeyedType): string => `emptyMap<Text, ${p.typed(type.of)}>()`

const isKey = ({ is }: Type): boolean => is === 'text' || is === 'number' || is === 'flag'

/** What `new Map(list)` and `new Set(list)` are, by the items of the list. */
function typeFrom(p: Printer, map: boolean, item: Type): KeyedType {
  const pairs = item.is === 'record' && item.tuple ? [...item.fields.values()] : undefined
  const [key, of] = !map
    ? [item, FLAG]
    : (pairs ?? (item.is === 'list' ? [item.of, item.of] : [NEVER, NEVER]))
  if (!key || !of || !isKey(key)) return p.refuse(DUORYN.keyedBy(map ? 'Map' : 'Set'))
  return keyedOf(map, key, of)
}

/** `new Map(from)` and `new Set(from)` */
export function keyed(p: Printer, { map, from, at }: Of<'keyed'>, want?: Type): Code {
  p.here = at
  const wanted = want && present(want)
  const type = wanted?.is === 'keyed' && wanted.map === map ? wanted : undefined
  const own = { made: true, own: true }
  if (!from) {
    if (!type) return p.refuse(DUORYN.keyedBy(map ? 'Map' : 'Set'))
    return { code: emptyKeyed(p, type), type, ...own }
  }
  const like = type && listOf(map ? pairType(type.key, type.of) : type.key)
  const code = there(p, p.value(from, like))
  // Another one, of which this is a copy.
  if (
    code.type.is === 'keyed' &&
    code.type.map === map &&
    (!type || typeText(type) === typeText(code.type))
  )
    return { ...code, type: type ?? code.type, code: p.fit(code, type ?? code.type) }
  const list = iterated(p, code)
  const item = list.type.is === 'list' ? list.type.of : NEVER
  if (item.is === 'never' && type)
    return { code: p.after(list.code, emptyKeyed(p, type)), type, ...own }
  const is = type ?? typeFrom(p, map, item)
  const [made, one] = [p.fresh('keyed'), p.fresh('one')]
  const part = (place: number): Code => {
    if (item.is === 'record' && item.tuple)
      return {
        code: `${one}.${fieldName(String(place))}`,
        type: item.fields.get(String(place)) ?? NEVER,
        ...originOf(list),
      }
    if (item.is === 'list' && (item.places ?? 0) > place)
      return { code: `${one}[${place}]`, type: item.of, ...originOf(list) }
    return p.refuse(DUORYN.keyedBy('Map'))
  }
  const key = map ? part(0) : { ...list, code: one, type: item }
  const value = map ? p.fitted(part(1), is.of) : { code: 'true', type: is.of }
  return {
    code: p.block(
      [
        `var ${made} = ${emptyKeyed(p, is)}`,
        `for ${one} in ${list.code} { ${made}.put(${keyText(p, is, key)}, ${value.code}) }`,
      ],
      made,
    ),
    type: is,
    ...originOf(list),
    blank: value.blank,
  }
}

/** `map.get(key)`, `map.has(key)` and `set.has(key)` */
export function entry(p: Printer, value: Of<'entry'>): Code {
  const { way, of, key, at } = value
  p.here = at
  const on = there(p, p.value(of))
  if (on.type.is === 'search') return searched(p, on, value)
  if (on.type.is === 'form') return posted(p, on, value)
  if (on.type.is !== 'keyed' || way === 'getAll') return p.refuse(DUORYN.method(way))
  const type = on.type
  // Any value may be asked for. One of another kind is not there, and TypeScript lets nobody ask.
  const name = keyText(p, type, there(p, p.value(key, type.key)))
  if (way === 'has') return { code: `${on.code}.has(${name})`, type: FLAG }
  if (!type.map) return p.refuse(DUORYN.method(way))
  return { ...p.found(`${on.code}.get(${name})`, type.of), ...originOf(on), blank: on.blank }
}

/** `size` */
export const sizeOf = (on: Code): Code => wholeNumber(`${on.code}.len`)

/** What is in it as a list. `way`: what a loop over it reads when nothing else is asked for. */
export function listed(p: Printer, on: Code, way?: 'keys' | 'values' | 'entries'): Code {
  const { type } = on
  if (type.is !== 'keyed') return p.refuse(DUORYN.unfinished())
  const what = way ?? (type.map ? 'entries' : 'keys')
  const [all, name] = [p.fresh('all'), p.fresh('name')]
  const key = keyOf(p, type, name)
  if (what === 'values' && type.map) {
    p.typed(type.of)
    return { code: `${on.code}.values()`, type: listOf(type.of), ...originOf(on) }
  }
  if (what !== 'entries') {
    const names = `${on.code}.keys()`
    const code = key.code === name ? names : `${names}.map(${name} => ${key.code})`
    return { code, type: listOf(type.key), made: true, own: true }
  }
  const value: Code = type.map ? { code: `${all}[${name}]`, type: type.of, ...originOf(on) } : key
  const item = tupleOf([type.key, value.type])
  p.typed(item)
  const each = `${all}.keys().map(${name} => ${pair(p, key, value)})`
  return { code: p.block([`let ${all} = ${on.code}`], each), type: listOf(item), ...originOf(on) }
}

/** `map.set(key, value)`, `set.add(key)`, `delete(key)` and `clear()`, as statements. */
export function change(
  p: Printer,
  { place, way, key, value, at }: Extract<Step, { op: 'enter' }>,
): string[] {
  p.here = at
  if (!('name' in place)) return p.refuse(DUORYN.state(), at)
  const held = p.held(place.name)
  const { code: on, type } = held
  const isOfMap = way === 'set' || way === 'grow' || way === 'grow?'
  if (type.is !== 'keyed' || isOfMap !== (type.map && way !== 'delete' && way !== 'clear'))
    return p.refuse(DUORYN.method(way), at)
  if (way === 'clear') return [`${on} = ${emptyKeyed(p, type)}`]
  if (!key) return p.refuse(DUORYN.method(way), at)
  const name = p.fresh('name')
  const before = `let ${name} = ${keyText(p, type, there(p, p.value(key, type.key)))}`
  if (way === 'delete') return [before, `${on}.remove(${name})`]
  if (!type.map) return [`${before}`, `${on}.put(${name}, true)`]
  if (!value) return p.refuse(DUORYN.method(way), at)
  if (way !== 'set') {
    if (type.of.is !== 'list') return p.refuse(DUORYN.method('push'), at)
    const item = p.fitted(p.value(value, type.of.of), type.of.of)
    p.sets(place.name, item)
    const grows = `${on}[${name}].push(${item.code})`
    if (way === 'grow?') return [before, `if ${on}.has(${name}) { ${grows} }`]
    // JavaScript has an error for a group that is not there.
    return [before, `let _ = ${p.cut(p.js('js_in', on, name))}`, grows]
  }
  const code = p.fitted(p.value(value, type.of), type.of)
  p.sets(place.name, code)
  return [before, `${on}.put(${name}, ${code.code})`]
}
