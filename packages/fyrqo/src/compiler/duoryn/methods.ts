/** The methods of texts, lists and numbers in Duoryn, without those that take a callback. */

import type { Value } from '../targets/form.ts'
import { FLAG, listOf, missing, NUMBER, TEXT, type Type, typeText } from '../targets/types.ts'
import { text } from './names.ts'
import { itemsOf } from './origin.ts'
import type { Code, Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asText, joined, type Of, there } from './values.ts'

/** What a method is written from. */
interface Given {
  readonly p: Printer
  readonly name: string
  readonly on: Code
  readonly args: readonly Value[]
}

const argument = ({ p }: Given, what: string): never => p.refuse(DUORYN.argument(what))

/** The only argument, which is a text. */
function part(given: Given): string {
  const { p, name, args } = given
  const [first, second] = args
  if (!first) return argument(given, `\`.${name}()\` takes a text here.`)
  if (second)
    return argument(given, `The second argument of \`.${name}()\` has no Duoryn form yet.`)
  const { code, type } = there(p, p.value(first))
  return type.is === 'text' ? code : argument(given, `\`.${name}()\` takes a text here.`)
}

const written = (value: Value | undefined): string | undefined =>
  value?.op === 'text' ? value.value : undefined

function replaced(given: Given): string {
  const { p, on, args } = given
  const [from, to] = args.map(written)
  if (!from || to === undefined || to.includes('$'))
    return argument(
      given,
      '`.replaceAll()` takes two written texts here, the first not empty and the second without `$`, which has a meaning of its own in JavaScript.',
    )
  return `${on.code}.replace(${args.map((arg) => p.value(arg).code).join(', ')})`
}

function repeated(given: Given): string {
  const { on, args } = given
  const [times] = args
  if (times?.op !== 'number' || !Number.isInteger(times.value) || times.value > 1e6)
    return argument(given, '`.repeat()` takes a written whole number here.')
  return `${on.code}.repeat(${times.value})`
}

function onText(given: Given): Code {
  const { p, name, on, args } = given
  const { code } = on
  switch (name) {
    case 'trim':
      return { code: p.js('js_trim', code), type: TEXT }
    case 'toString':
      return on
    case 'includes':
      return { code: `${code}.contains(${part(given)})`, type: FLAG }
    case 'startsWith':
    case 'endsWith':
      return { code: `${code}.${name}(${part(given)})`, type: FLAG }
    case 'split':
      if (!written(args[0]))
        argument(given, '`.split()` takes a written text here, which is not empty.')
      return { code: `${code}.split(${part(given)})`, type: listOf(TEXT), own: true }
    case 'replaceAll':
      return { code: replaced(given), type: TEXT }
    case 'repeat':
      return { code: repeated(given), type: TEXT }
    case 'concat':
      return {
        code: `(${[code, ...args.map((arg) => asText(p, p.value(arg)))].join(' + ')})`,
        type: TEXT,
      }
    case 'toUpperCase':
    case 'toLowerCase':
      return p.refuse(DUORYN.letterCase(name))
    case 'indexOf':
    case 'slice':
    case 'padStart':
    case 'padEnd':
      return p.refuse(DUORYN.textLength(`.${name}()`))
    default:
      return p.refuse(DUORYN.method(name))
  }
}

/** The value that a list is searched for. */
function sought(given: Given, of: Type): string {
  const { p, name, args } = given
  const [value, from] = args
  if (!value || from) return argument(given, `\`.${name}()\` takes one argument here.`)
  const code = p.value(value, of)
  if (of.is === 'list' || of.is === 'record' || missing(of)) p.refuse(DUORYN.identity())
  // A list without anything that is missing has none of it.
  there(p, code)
  return p.fit(code, of)
}

function joinedText(given: Given, of: Type): string {
  const { p, on, args } = given
  const [separator] = args
  const between = separator ? part(given) : text(',')
  if (of.is === 'text') return `${on.code}.join(${between})`
  const item = p.fresh('item')
  const each = { code: item, type: of }
  const shown = missing(of) ? p.match(each, (value) => asText(p, value), '""') : asText(p, each)
  return `${on.code}.map(${item} => ${shown}).join(${between})`
}

/** `xs.slice(from, to)`, whose arguments may be left out. */
function sliced(given: Given): string {
  const { p, on, args } = given
  const place = (value: Value | undefined, or: string): string => {
    if (!value || value.op === 'undefined') return or
    const { code, type } = there(p, p.value(value))
    return type.is === 'number' ? code : argument(given, '`.slice()` takes numbers.')
  }
  p.typed(on.type)
  return p.js('js_slice', on.code, place(args[0], '0.0'), place(args[1], '(1.0 / 0.0)'))
}

function onList(given: Given, of: Type): Code {
  const { p, name, on, args } = given
  const { code, type } = on
  switch (name) {
    case 'includes': {
      const value = sought(given, of)
      return {
        code: of.is === 'number' ? p.js('js_has', code, value) : `${code}.contains(${value})`,
        type: FLAG,
      }
    }
    case 'indexOf':
      return { code: p.js('js_index', code, sought(given, of)), type: NUMBER }
    case 'join':
      return { code: joinedText(given, of), type: TEXT }
    case 'slice':
      return { code: sliced(given), type, ...itemsOf(on) }
    case 'reverse':
      return { code: `${code}.reversed()`, type, ...itemsOf(on) }
    case 'concat': {
      const others = args.map((arg) => {
        const value = p.value(arg, arg.op === 'list' ? type : of)
        return { spread: value.type.is === 'list', code: value }
      })
      return joined(p, [{ spread: true, code: on }, ...others])
    }
    default:
      return p.refuse(DUORYN.method(name))
  }
}

function onNumber(given: Given): Code {
  const { p, name, on, args } = given
  const [digits] = args
  if (name === 'toString') return { code: asText(p, on), type: TEXT }
  if (name !== 'toFixed') return p.refuse(DUORYN.method(name))
  if (digits && (digits.op !== 'number' || !(digits.value >= 0 && digits.value <= 100)))
    return argument(given, '`.toFixed()` takes a written number from 0 to 100 here.')
  const places = digits?.op === 'number' ? Math.trunc(digits.value) : 0
  return { code: p.js('js_fixed', on.code, String(places)), type: TEXT }
}

export function method(p: Printer, { on, name, args, at }: Of<'method'>): Code {
  const code = p.value(on.value)
  p.here = at
  there(p, code)
  const given: Given = { p, name, on: code, args }
  switch (code.type.is) {
    case 'text':
      return onText(given)
    case 'list':
      return onList(given, code.type.of)
    case 'number':
      return onNumber(given)
    case 'flag':
      if (name === 'toString') return { code: asText(p, code), type: TEXT }
      return p.refuse(DUORYN.method(name))
    case 'unclear':
      return p.refuse(DUORYN.type(code.type.what))
    default:
      return p.refuse(
        name === 'toString' ? DUORYN.asText(typeText(code.type)) : DUORYN.method(name),
      )
  }
}
