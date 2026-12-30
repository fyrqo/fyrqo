/** `Headers` that the code makes, in Duoryn: a list of names in small letters, each with one value. */

import { ANSWER_INIT } from '../rust/request.ts'
import type { Step } from '../targets/form.ts'
import { FLAG, HEADERS, listOf, maybe, present, TEXT } from '../targets/types.ts'
import type { Code } from './code.ts'
import { listText } from './names.ts'
import type { Printer } from './print.ts'
import { pairsIn } from './queries.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of, there } from './values.ts'

const PAIR = listOf(TEXT, 2)
const headers = (code: string): Code => ({ code, type: HEADERS, made: true, own: true })

/** `new Headers(from)` */
export function headersOf(p: Printer, { from, at }: Of<'headers'>): Code {
  if (!from) return headers('emptyList<List<Text>>()')
  const of = p.value(from)
  p.here = at
  return headersFrom(p, of)
}

function headersFrom(p: Printer, of: Code): Code {
  if (of.type.is === 'headers') return headers(of.code)
  return headers(p.cut(p.js('js_headers', pairsIn(p, of))))
}

/** A name of a header. A text that is none goes to the JavaScript, which has an error for it. */
function nameOf(p: Printer, key: Code): string {
  if (present(key.type).is !== 'text') return p.refuse(DUORYN.builtin('a name that is no text'))
  return p.cut(p.js('js_header_name', asText(p, there(p, key))))
}

/** `get()` and `has()` */
export function headerRead(p: Printer, on: Code, { way, key }: Of<'entry'>): Code {
  if (way === 'getAll') return p.refuse(DUORYN.method(way))
  const found = p.js('js_header_get', on.code, nameOf(p, p.value(key)))
  if (way === 'has') return { code: `${found}.isSome()`, type: FLAG }
  return { code: found, type: maybe(TEXT, 'null') }
}

/** The names in their order, each with all of its values, as every loop over them has it. */
export const headerList = (p: Printer, on: Code): Code => ({
  code: p.js('js_header_list', on.code),
  type: listOf(PAIR),
  made: true,
  own: true,
})

/** `keys()`, `values()` and `entries()` */
export function headerMethod(p: Printer, on: Code, name: string): Code {
  if (name === 'entries') return headerList(p, on)
  if (name !== 'keys' && name !== 'values') return p.refuse(DUORYN.method(name))
  const one = p.fresh('one')
  const code = `${headerList(p, on).code}.map(${one} => ${one}[${name === 'keys' ? 0 : 1}])`
  return { code, type: listOf(TEXT), made: true, own: true }
}

/** `headers.set('x-total', total)`, `append()` and `delete()` */
export function headerChange(
  p: Printer,
  on: string,
  { way, key, value, at }: Extract<Step, { op: 'enter' }>,
): string[] {
  if (!key) return p.refuse(DUORYN.method(way), at)
  const name = p.fresh('name')
  const named = p.value(key)
  // Only the JavaScript sends several of them.
  if (way !== 'delete' && /^"set-cookie"$/i.test(named.code)) return p.refuse(ANSWER_INIT(), at)
  const before = `let ${name} = ${nameOf(p, named)}`
  p.here = at
  const one = p.fresh('one')
  if (way === 'delete') return [before, `${on} = ${on}.filter(${one} => ${one}[0] != ${name})`]
  if (!value || (way !== 'set' && way !== 'append')) return p.refuse(DUORYN.method(way), at)
  const to = p.cut(p.js('js_header_value', asText(p, there(p, p.value(value)))))
  return way === 'set'
    ? [before, `${on} = ${p.js('js_query_set', on, name, to)}`]
    : [before, `${on}.push([${name}, ${to}])`]
}

/** `answer` with the headers in `from`. `others`: names that the JavaScript sends. */
export function headersGiven(
  p: Printer,
  answer: string,
  from: Of<'answer'>['headers'][number]['value'],
  others: readonly string[],
): string {
  const given = headersFrom(p, p.value(from))
  const { compared, page } = p.around
  if (compared && (page || p.gives?.is === 'passed' || p.gives?.is === 'leaving'))
    p.refuse(DUORYN.comparedHeader('the names in `new Headers()`'))
  const all = p.fresh('all')
  // What makes a page of an answer has headers of its own, which the JavaScript adds.
  const list = `js_headers_sent(${given.code}, ${listText(others)}, ${compared !== undefined})`
  p.around.helpers.add('js_headers_sent')
  const [names, values] = [0, 1].map((i) => `${all}.map(_one => _one[${i}])`)
  return p.block(
    [`let ${all} = ${p.cut(list)}`],
    p.risky(`withHeaders(${answer}, ${names}, ${values})`),
  )
}
