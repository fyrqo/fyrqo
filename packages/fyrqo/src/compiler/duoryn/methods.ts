/** The methods of texts, lists and numbers in Duoryn, without those that take a callback. */

import type { Value } from '../targets/form.ts'
import {
  FLAG,
  listOf,
  maybe,
  missing,
  NUMBER,
  present,
  TEXT,
  type Type,
  typeText,
} from '../targets/types.ts'
import { byteList, byteSlice } from './bytes.ts'
import type { Code } from './code.ts'
import { headerMethod } from './headers.ts'
import { joined } from './items.ts'
import { listed } from './keyed.ts'
import { hasMixed } from './mixed.ts'
import { text } from './names.ts'
import { itemsOf, originOf } from './origin.ts'
import { cutOf, unitsOf } from './positions.ts'
import type { Printer } from './print.ts'
import { queryMethod } from './queries.ts'
import { DUORYN } from './rules.ts'
import { asList, counted } from './tuples.ts'
import { asText, numeric, type Of, there } from './values.ts'
import { wholeNumber } from './whole.ts'

/** What a method is written from. */
interface Given {
  readonly p: Printer
  readonly name: string
  readonly on: Code
  readonly args: readonly Value[]
}

const argument = ({ p }: Given, what: string): never => p.refuse(DUORYN.argument(what))

/** The first argument, which is a text. */
function sought(given: Given): string {
  const { p, name, args } = given
  const [first] = args
  if (!first) return argument(given, `\`.${name}()\` takes a text here.`)
  const { code, type } = there(p, p.value(first))
  return type.is === 'text' ? code : argument(given, `\`.${name}()\` takes a text here.`)
}

/** The only argument, which is a text. */
function part(given: Given): string {
  if (given.args[1])
    return argument(given, `The second argument of \`.${given.name}()\` has no Duoryn form yet.`)
  return sought(given)
}

/** An argument that is a position, or what stands for one that is left out. */
function position(given: Given, value: Value | undefined, or: string): string {
  const { p, name } = given
  if (!value || value.op === 'undefined') return or
  const { code, type } = there(p, p.value(value))
  return type.is === 'number' ? code : argument(given, `\`.${name}()\` takes numbers.`)
}

const START = '0.0'
const END = '(1.0 / 0.0)'

/** `includes`, `startsWith` and `endsWith`, from a position or up to one. */
function holds(given: Given): string {
  const { p, name, on, args } = given
  const text = sought(given)
  const at = args[1]
  if (!at || at.op === 'undefined')
    return `${on.code}.${name === 'includes' ? 'contains' : name}(${text})`
  const units = unitsOf(p, on)
  if (name === 'endsWith') return p.js('js_ends', units, text, position(given, at, END))
  const from = position(given, at, START)
  if (name === 'startsWith') return p.js('js_starts', units, text, from)
  return `(${p.js('js_seek', units, text, from)} >= 0)`
}

/** `padStart` and `padEnd`. */
function padded(given: Given): string {
  const { p, name, on, args } = given
  const [size, by] = args
  if (!size) return argument(given, `\`.${name}()\` takes a number.`)
  const isWritten =
    size.op === 'number' && Number.isInteger(size.value) && Math.abs(size.value) <= 1e6
  const fill = by && by.op !== 'undefined' ? there(p, p.value(by)) : SPACE
  if (fill.type.is !== 'text') return argument(given, `\`.${name}()\` fills with a text.`)
  const kept = p.fresh('text')
  const to = isWritten ? String(size.value) : p.cut(p.js('js_size', position(given, size, START)))
  const all = [kept, to, unitsOf(p, fill)] as const
  const adds = fill.plain ? p.js('js_padding', ...all) : p.cut(p.js('js_padding_cut', ...all))
  const code = name === 'padStart' ? `(${adds} + ${kept})` : `(${kept} + ${adds})`
  return p.block([`let ${kept} = ${on.code}`], code)
}

const SPACE: Code = { code: '" "', type: TEXT, plain: true }

const written = (value: Value | undefined): string | undefined =>
  value?.op === 'text' ? value.value : undefined

function replaced(given: Given): string {
  const { p, on, args, name } = given
  const [from, to] = args.map(written)
  if (args.length < 2 || from === '' || to?.includes('$'))
    return argument(
      given,
      `\`.${name}()\` takes two texts here, the first not empty and the second without \`$\`, which has a meaning of its own in JavaScript.`,
    )
  const all = name === 'replaceAll'
  const texts = args.map((arg) => p.fit(there(p, p.value(arg)), TEXT))
  if (from === undefined || to === undefined)
    return p.cut(p.js('js_replace', on.code, ...texts, String(all)))
  return all
    ? `${on.code}.replace(${texts.join(', ')})`
    : p.js('js_replace_first', on.code, ...texts)
}

function repeated(given: Given): Code {
  const { p, on, args } = given
  const [times] = args
  if (!times) return argument(given, '`.repeat()` takes a number.')
  const isWritten = times.op === 'number' && Number.isInteger(times.value) && times.value <= 1e6
  const code = isWritten
    ? `${on.code}.repeat(${times.value})`
    : p.cut(p.js('js_repeat', on.code, p.fit(there(p, p.value(times)), NUMBER)))
  return { code, type: TEXT }
}

/** `split`, at most so many. */
function divided(given: Given): string {
  const { p, on, args } = given
  const [by, most] = args
  const at = sought(given)
  const all = written(by) ? `${on.code}.split(${at})` : p.cut(p.js('js_split', on.code, at))
  if (!most || most.op === 'undefined') return all
  return p.js('js_limited', all, position(given, most, START))
}

const TRIMS = { trim: 'js_trim', trimEnd: 'js_trim_end', trimStart: 'js_trim_start' } as const

function onText(given: Given): Code {
  const { p, name, on, args } = given
  const { code } = on
  switch (name) {
    case 'trim':
    case 'trimEnd':
    case 'trimStart':
      return { code: p.js(TRIMS[name], code), type: TEXT }
    case 'at':
      return {
        code: p.cut(p.js('js_text_at', unitsOf(p, on), position(given, args[0], START))),
        type: maybe(TEXT, 'undefined'),
      }
    case 'charAt':
      return {
        code: p.cut(p.js('js_char_at', unitsOf(p, on), position(given, args[0], START))),
        type: TEXT,
      }
    case 'substring': {
      const [from, to] = [position(given, args[0], START), position(given, args[1], END)]
      return { code: p.cut(p.js('js_between', unitsOf(p, on), from, to)), type: TEXT }
    }
    case 'lastIndexOf':
      return wholeNumber(p.js('js_seek_last', unitsOf(p, on), part(given)))
    case 'toString':
      return on
    case 'includes':
    case 'startsWith':
    case 'endsWith':
      return { code: holds(given), type: FLAG }
    case 'split':
      return { code: divided(given), type: listOf(TEXT), own: true }
    case 'replace':
    case 'replaceAll':
      return { code: replaced(given), type: TEXT }
    case 'repeat':
      return repeated(given)
    case 'concat':
      return {
        code: `(${[code, ...args.map((arg) => asText(p, p.value(arg)))].join(' + ')})`,
        type: TEXT,
      }
    case 'toUpperCase':
      return { code: `${code}.upper()`, type: TEXT, plain: on.plain ?? false }
    case 'toLowerCase':
      return { code: `${code}.lower()`, type: TEXT, plain: on.plain ?? false }
    case 'indexOf': {
      const text = sought(given)
      return wholeNumber(p.js('js_seek', unitsOf(p, on), text, position(given, args[1], START)))
    }
    case 'slice':
      return cutOf(p, on, position(given, args[0], START), position(given, args[1], END))
    case 'padStart':
    case 'padEnd':
      return { code: padded(given), type: TEXT }
    default:
      return p.refuse(DUORYN.method(name))
  }
}

/** The value that a list is searched for. */
function searched(given: Given, of: Type): string {
  const { p, name, args } = given
  const [value, from] = args
  if (!value || from) return argument(given, `\`.${name}()\` takes one argument here.`)
  const code = p.value(value, of)
  if (
    of.is === 'list' ||
    of.is === 'record' ||
    of.is === 'table' ||
    of.is === 'keyed' ||
    missing(of)
  )
    p.refuse(DUORYN.identity())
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
  p.typed(on.type)
  return p.js('js_slice', on.code, position(given, args[0], START), position(given, args[1], END))
}

function onList(given: Given, of: Type): Code {
  const { p, name, on, args } = given
  const { code, type } = on
  switch (name) {
    case 'includes': {
      const value = searched(given, of)
      if (of.is === 'mixed') return hasMixed(p, code, value)
      return {
        code: of.is === 'number' ? p.js('js_has', code, value) : `${code}.contains(${value})`,
        type: FLAG,
      }
    }
    case 'indexOf':
      return { code: p.js('js_index', code, searched(given, of)), type: NUMBER }
    case 'join':
      return { code: joinedText(given, of), type: TEXT }
    case 'values':
      return on
    case 'entries':
    case 'keys':
      return counted(p, on, of, name === 'entries')
    case 'slice':
      return { code: sliced(given), type, ...itemsOf(on) }
    case 'lastIndexOf':
      return { code: p.js('js_index_last', code, searched(given, of)), type: NUMBER }
    case 'at':
      return {
        ...p.found(p.js('js_item_at', code, position(given, args[0], START)), of),
        ...itemsOf(on),
        blank: on.blank,
      }
    case 'flat':
      if (of.is === 'maybe' && present(of).is === 'list') p.refuse(DUORYN.whichMissing())
      if (of.is !== 'list') return { code, type, ...itemsOf(on) }
      p.typed(of)
      return { code: p.js('js_flat', code), type: of, ...itemsOf(on) }
    case 'toReversed':
    case 'reverse':
      return { code: `${code}.reversed()`, type, ...itemsOf(on) }
    case 'with': {
      // A place that the list does not have is an error of JavaScript, and one from the end its own.
      const [index, value] = args
      if (!index || !value) return p.refuse(DUORYN.method(name))
      const [all, at] = [p.fresh('all'), p.fresh('at')]
      const spot = p.cut(p.js('js_spot', numeric(p, p.value(index)), `${all}.len`))
      const next = p.value(value, of)
      const lines = [
        `var ${all} = ${code}`,
        `let ${at} = ${spot}`,
        `${all}[${at}] = ${p.fit(next, of)}`,
      ]
      return { code: p.block(lines, all), type, ...originOf(on, next) }
    }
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
  if (name === 'toString' && args[0])
    return {
      code: p.cut(p.js('js_text_based', on.code, numeric(p, p.value(args[0])))),
      type: TEXT,
    }
  if (name === 'toString') return { code: asText(p, on), type: TEXT }
  if (name !== 'toFixed') return p.refuse(DUORYN.method(name))
  if (digits && digits.op !== 'number') {
    const places = p.cut(p.js('js_fixed_places', numeric(p, p.value(digits))))
    return { code: p.js('js_fixed', on.code, places), type: TEXT }
  }
  const places = digits ? Math.trunc(digits.value) : 0
  if (places < 0 || places > 100)
    return argument(given, '`.toFixed()` takes a number from 0 to 100.')
  return { code: p.js('js_fixed', on.code, String(places)), type: TEXT }
}

export function method(p: Printer, { on, name, args, at }: Of<'method'>): Code {
  const code = asList(p, p.value(on.value))
  p.here = at
  there(p, code)
  const given: Given = { p, name, on: code, args }
  if (code.type.is === 'keyed' && (name === 'keys' || name === 'values' || name === 'entries'))
    return listed(p, code, name)
  switch (code.type.is) {
    case 'text':
      return onText(given)
    case 'list':
      return onList(given, code.type.of)
    case 'number':
      return onNumber(given)
    case 'address':
    case 'big':
    case 'flag':
    case 'mixed':
      if (name === 'toString' && args.length === 0) return { code: asText(p, code), type: TEXT }
      return p.refuse(DUORYN.method(name))
    case 'search':
      return queryMethod(p, code, name, args.length)
    case 'headers':
      return headerMethod(p, code, name)
    case 'bytes':
      if (name === 'slice')
        return byteSlice(
          p,
          code,
          args.map((arg) => numeric(p, p.value(arg))),
        )
      if (!/^(at|includes|indexOf|lastIndexOf|join)$/.test(name))
        return p.refuse(DUORYN.method(name))
      return onList({ ...given, on: byteList(p, code) }, NUMBER)
    case 'unclear':
      return p.refuse(DUORYN.type(code.type.what))
    default:
      return p.refuse(
        name === 'toString' ? DUORYN.asText(typeText(code.type)) : DUORYN.method(name),
      )
  }
}
