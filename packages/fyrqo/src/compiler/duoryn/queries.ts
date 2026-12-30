/** `URLSearchParams` in Duoryn: that of the request, and those that the code makes. */

import type { Step } from '../targets/form.ts'
import { FLAG, listOf, maybe, present, SEARCH, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import { iterated } from './items.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of, there } from './values.ts'
import { wholeNumber } from './whole.ts'

const PAIR = listOf(TEXT, 2)

/** The names and values. Those of the request are read from its address when code asks for all of them. */
export const pairsOf = (p: Printer, on: Code): string =>
  on.live ? p.after(on.code, 'askedPairs()') : on.code

/** The same as a list, each item with a name and a value. */
export const pairList = (p: Printer, on: Code): Code => ({
  code: pairsOf(p, on),
  type: listOf(PAIR),
  made: true,
  own: true,
})

const query = (code: string): Code => ({ code, type: SEARCH, made: true, own: true })

/** `new URLSearchParams(from)` */
export function queried(p: Printer, { from, at }: Of<'query'>): Code {
  if (!from) return query('emptyList<List<Text>>()')
  const of = p.value(from)
  p.here = at
  const { code, type } = there(p, of)
  if (type.is === 'text') return query(p.js('js_query', code))
  return query(type.is === 'search' ? pairsOf(p, of) : pairsIn(p, of))
}

/** The names and values that an object, a table or a list of pairs gives `new URLSearchParams()` and `new Headers()`. */
export function pairsIn(p: Printer, of: Code): string {
  const { code, type } = there(p, of)
  if (type.is === 'record' && !type.tuple) {
    const all = p.fresh('all')
    const pairs = [...type.fields].map(([name, is]) => {
      // JavaScript writes `undefined` for one that is missing, which nobody wants.
      const value = there(p, { code: `${all}.${fieldName(name)}`, type: is })
      return `[${text(name)}, ${asText(p, value)}]`
    })
    if (pairs.length === 0) return p.after(code, 'emptyList<List<Text>>()')
    return p.block([`let ${all} = ${code}`], `[${pairs.join(', ')}]`)
  }
  if (type.is === 'table') {
    const [all, name] = [p.fresh('all'), p.fresh('name')]
    const value = asText(p, there(p, { code: `${all}[${name}]`, type: type.of }))
    const each = `${p.js('js_keys', all)}.map(${name} => [${name}, ${value}])`
    return p.block([`let ${all} = ${code}`], each)
  }
  const { code: list, type: is } = iterated(p, of)
  const item = is.is === 'list' ? is.of : is
  if (item.is === 'record' && item.tuple && item.fields.size === 2) {
    const one = p.fresh('one')
    const [name, value] = [...item.fields].map(([field, type]) =>
      asText(p, there(p, { code: `${one}.${fieldName(field)}`, type })),
    )
    return `${list}.map(${one} => [${name}, ${value}])`
  }
  if (item.is !== 'list' || item.of.is !== 'text') return p.refuse(DUORYN.asText(typeText(item)))
  // JavaScript has an error for one that is no pair.
  return item.places === 2 ? list : p.cut(p.js('js_only_pairs', list))
}

/** `get()`, `has()` and `getAll()` */
export function searched(p: Printer, on: Code, { way, key }: Of<'entry'>): Code {
  const asked = p.value(key)
  if (present(asked.type).is !== 'text') return p.refuse(DUORYN.builtin('a name that is no text'))
  const name = asText(p, there(p, asked))
  if (way === 'getAll') {
    const one = p.fresh('one')
    const own = `${on.code}.filter(${one} => ${one}[0] == ${name}).map(${one} => ${one}[1])`
    return { code: on.live ? p.after(on.code, `askedQueries(${name})`) : own, type: listOf(TEXT) }
  }
  const found = on.live
    ? p.after(on.code, `askedQuery(${name})`)
    : p.js('js_query_get', on.code, name)
  if (way === 'has') return { code: `${found}.isSome()`, type: FLAG }
  return { code: found, type: maybe(TEXT, 'null') }
}

/** `keys()`, `values()`, `entries()` and `toString()` */
export function queryMethod(p: Printer, on: Code, name: string, count: number): Code {
  if (name === 'toString' && count === 0) return { code: asText(p, on), type: TEXT }
  if (name === 'entries') return pairList(p, on)
  if (name !== 'keys' && name !== 'values') return p.refuse(DUORYN.method(name))
  const one = p.fresh('one')
  const code = `${pairsOf(p, on)}.map(${one} => ${one}[${name === 'keys' ? 0 : 1}])`
  return { code, type: listOf(TEXT), made: true, own: true }
}

export const querySize = (p: Printer, on: Code): Code => wholeNumber(`${pairsOf(p, on)}.len`)

/** `params.set('page', next)`, `append()` and `delete()` */
export function queryChange(
  p: Printer,
  on: string,
  { way, key, value, at }: Extract<Step, { op: 'enter' }>,
): string[] {
  const said = (of: typeof key): string => {
    const code = of ? p.value(of) : p.refuse(DUORYN.method(way), at)
    p.here = at
    return asText(p, there(p, code))
  }
  const name = p.fresh('name')
  const before = `let ${name} = ${said(key)}`
  const one = p.fresh('one')
  switch (way) {
    case 'set':
      return [before, `${on} = ${p.js('js_query_set', on, name, said(value))}`]
    case 'append':
      return [before, `${on}.push([${name}, ${said(value)}])`]
    case 'delete': {
      if (!value) return [before, `${on} = ${on}.filter(${one} => ${one}[0] != ${name})`]
      const what = p.fresh('value')
      const stays = `${one}[0] != ${name} || ${one}[1] != ${what}`
      return [before, `let ${what} = ${said(value)}`, `${on} = ${on}.filter(${one} => ${stays})`]
    }
    default:
      return p.refuse(DUORYN.method(way), at)
  }
}
