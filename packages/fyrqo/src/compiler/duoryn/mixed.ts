/** `string | number` and the like: one type in Duoryn, whose value says of which kind it is. */

import {
  FLAG,
  type Kinds,
  type MixedType,
  maybe,
  missing,
  mix,
  present,
  type Type,
  typeText,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'

const CASES: Readonly<Record<Kinds, string>> = {
  text: 'JsMixed.MixedText',
  number: 'JsMixed.MixedNumber',
  flag: 'JsMixed.MixedFlag',
  big: 'JsMixed.MixedBig',
}

const isKind = (is: string): is is Kinds => Object.hasOwn(CASES, is)

/** A value of one kind as one that may be of others. */
export function asMixed(p: Printer, { code, type }: Code, to: MixedType): string {
  if (type.is === 'mixed' && type.kinds.every((kind) => to.kinds.includes(kind))) return code
  if (!isKind(type.is) || !to.kinds.includes(type.is))
    return p.refuse(DUORYN.mixedValue(typeText(type), typeText(to)))
  p.typed(to)
  return `${CASES[type.is]}(${type.is === 'big' ? `${code}.decimalText()` : code})`
}

/** The value where the code has looked of which kind it is: `here` is what TypeScript knows of it. */
export function onlyKind(p: Printer, from: Code, here: Type): Code {
  const { is } = present(here)
  const { type, code } = from
  if (type.is !== 'mixed' || !isKind(is)) return from
  return { ...from, code: p.js(`js_mixed_${is}`, code), type: { is } }
}

/** `a === b`, where one may be of several kinds. */
export function sameMixed(p: Printer, a: Code, b: Code): string {
  const all = mix(present(a.type), present(b.type))
  if (!all) return p.refuse(DUORYN.otherKinds(typeText(a.type), typeText(b.type)))
  const [x, y] = [a, b].map((side) => {
    const empty = missing(side.type)
    return { code: p.fit(side, empty ? maybe(all, empty) : all), type: side.type }
  })
  if (!x || !y) return 'false'
  const same = (one: string, other: string): string => p.js('js_mixed_same', one, other)
  if (!missing(x.type) && !missing(y.type)) return same(x.code, y.code)
  const [first, second] = [p.fresh('one'), p.fresh('other')]
  if (missing(x.type) && missing(y.type)) {
    const inner = `(match ${y.code} { Some(${second}) { ${same(first, second)} } None { false } })`
    return `(match ${x.code} { Some(${first}) { ${inner} } None { ${y.code}.isNone() } })`
  }
  const [may, sure] = missing(x.type) ? [x, y] : [y, x]
  return `(match ${may.code} { Some(${first}) { ${same(first, sure.code)} } None { false } })`
}

const NAMES: Readonly<Partial<Record<Type['is'], string>>> = {
  text: 'string',
  number: 'number',
  flag: 'boolean',
  big: 'bigint',
  list: 'object',
  record: 'object',
  table: 'object',
  date: 'object',
  function: 'function',
}

/** `typeof value` */
export function typeName(p: Printer, code: Code): Code {
  const type = { is: 'text' } as const
  if (code.type.is === 'mixed') return { code: p.js('js_mixed_kind', code.code), type }
  const empty = 'empty' in code.type ? code.type.empty : undefined
  if (empty === 'either') p.refuse(DUORYN.whichMissing())
  const none = empty === 'null' ? '"object"' : '"undefined"'
  if (code.type.is === 'nothing') return { code: p.after(code.code, none), type }
  if (code.type.is === 'maybe')
    return { code: p.which(code, (some) => typeName(p, some).code, none), type }
  const name = NAMES[code.type.is]
  if (code.type.is === 'unclear') p.refuse(DUORYN.type(code.type.what))
  return name ? { code: p.after(code.code, text(name)), type } : p.refuse(DUORYN.builtin('typeof'))
}

export const hasMixed = (p: Printer, list: string, value: string): Code => {
  const item = p.fresh('item')
  const each = p.js('js_mixed_same', item, value)
  return { code: `${list}.any(${item} => ${each})`, type: FLAG }
}
