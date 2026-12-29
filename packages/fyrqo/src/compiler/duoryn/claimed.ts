/** `value!` and `value as Type`: TypeScript is sure of it, or the program looks whether it is so. */

import { missing, present, same, type Type } from '../targets/types.ts'
import type { Code } from './code.ts'
import { number, text } from './names.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'

/** `value!`. JavaScript goes on without a value: it answers the request when there is none. */
export function sure(p: Printer, code: Code, at: number): Code {
  if (!missing(code.type)) return code
  if (code.type.is === 'nothing') return p.refuse(DUORYN.unfinished(), at)
  const { made, type } = code
  return {
    code: p.cut(p.js('js_local', p.maybe(code).code)),
    type: present(type),
    made: made === true,
  }
}

/** `value as Type`. JavaScript answers the request when it is something else. */
export function claimed(p: Printer, { value, written, at }: Of<'claimed'>): Code {
  const says = p.around.types.claimed(at) ?? p.refuse(DUORYN.assertion(written), at)
  const { type, only, long, fields } = says
  const has = p.value(value, type)
  p.here = at
  const there = missing(type) ? has : sure(p, has, at)
  if (fields) return oneOf(p, there, type)
  const code = same(there.type, type) ? there : { ...there, code: p.fit(there, type), type }
  if (long) {
    const name = p.fresh('claimed')
    const isSo = p.js('js_so', name, lengths(p, name, type) ?? 'true')
    return { ...code, code: p.block([`let ${name} = ${code.code}`], p.cut(isSo)), whole: undefined }
  }
  if (!only) return code
  const all = `[${only.map((one) => (typeof one === 'string' ? text(one) : number(one))).join(', ')}]`
  const [name, item] = [p.fresh('claimed'), p.fresh('item')]
  const test = (one: string, of: Type): string =>
    of.is === 'list' ? `${one}.all(${item} => ${all}.contains(${item}))` : `${all}.contains(${one})`
  const isSo = missing(type)
    ? p.match({ code: name, type }, (some) => test(some.code, some.type), 'true')
    : test(name, type)
  return {
    ...code,
    code: p.block([`let ${name} = ${code.code}`], p.cut(p.js('js_so', name, isSo))),
    whole: undefined,
  }
}

/** One of several objects, by the fields that it has. */
function oneOf(p: Printer, from: Code, type: Type): Code {
  const known = present(type)
  const [name, one] = [p.fresh('claimed'), p.fresh('claimed')]
  if (known.is !== 'record') return p.refuse(DUORYN.unfinished())
  const has = (some: Code): string => {
    const fields = some.type.is === 'record' ? some.type.fields : new Map<string, Type>()
    const asked = [...known.fields].filter(([key, wants]) => {
      const of = fields.get(key)
      return of && missing(of) && !missing(wants)
    })
    return asked.map(([key]) => `${some.code}.${fieldName(key)}.isSome()`).join(' && ') || 'true'
  }
  const all = { ...from, code: name }
  const isSo = missing(from.type) ? p.match(all, has, 'true') : has(all)
  const lines = [`let ${name} = ${from.code}`, `let ${one} = ${p.cut(p.js('js_so', name, isSo))}`]
  const code = p.block(lines, p.fit({ ...from, code: one, known }, type))
  return { ...from, code, type, known: undefined }
}

/** Whether the lists in `value` are as long as the type says, or `undefined` where it says nothing of that. */
function lengths(p: Printer, value: string, type: Type): string | undefined {
  if (type.is !== 'list') return undefined
  const item = p.fresh('item')
  const inner = lengths(p, item, type.of)
  const all = inner && `${value}.all(${item} => ${inner})`
  const own = type.places === undefined ? undefined : `${value}.len == ${type.places}`
  return own && all ? `(${own} && ${all})` : (own ?? all)
}
