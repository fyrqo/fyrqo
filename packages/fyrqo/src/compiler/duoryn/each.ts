/** The methods of a list that call a function for each item, in Duoryn. */

import type { Step, Value } from '../targets/form.ts'
import { FLAG, listOf, MARKUP, maybe, missing, present, type Type } from '../targets/types.ts'
import { blankAs } from './blank.ts'
import { byteList } from './bytes.ts'
import type { Code, Loop } from './code.ts'
import { iterated } from './items.ts'
import { nameIn } from './names.ts'
import { itemsOf, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { braces, over, passed, statements } from './steps.ts'
import { asList } from './tuples.ts'
import { type Of, there } from './values.ts'
import { wholeNumber } from './whole.ts'

/** The type of the parameter that holds the helper `name`, as TypeScript has it. */
function paramType(p: Printer, takes: readonly Step[], name: string): Type | undefined {
  for (const step of takes) {
    if (step.op === 'let' && step.value.op === 'helper' && step.value.name === name)
      return p.around.types.at(step.at)
  }
  return undefined
}

/** What the callback does with one item. */
interface Callback {
  readonly list: Code
  readonly of: Type
  readonly item: string
  /** The variable that counts the items, when something reads it. */
  readonly index: string | undefined
  readonly takes: readonly string[]
  readonly gives: Code
  /** An error in it leaves the function or a `try`, which a function behind `=>` can't do. */
  readonly leaves: boolean
  /** The loop that it runs in when it is one. */
  readonly loop: Loop
}

/** `on.map((item) => …)` and the like. */
export function each(p: Printer, value: Of<'each'>, want: Type | undefined): Code {
  const { way, on, helpers, takes, gives, start, at } = value
  const list = listed(p, p.value(on.value), way, at)
  const { type } = list
  const first = start && p.value(start, paramType(p, takes, helpers.total ?? ''))
  const total = first && {
    name: p.fresh(nameIn(takes, helpers.total ?? '', 'total')),
    type: paramType(p, takes, helpers.total ?? '') ?? first.type,
  }
  const loop: Loop = {}
  const written = (): Callback => {
    const { item, index } = itemNames(p, takes, helpers, list)
    if (total && helpers.total)
      p.hold(helpers.total, p.variable(helpers.total, total.name, total.type))
    const before = p.leaves
    const lines = statements(p, takes)
    const wanted = way === 'map' && want?.is === 'list' ? want.of : total?.type
    const tests = way !== 'map' && way !== 'flatMap' && way !== 'reduce'
    const code = tests ? { code: p.test(gives), type: FLAG } : p.value(gives, wanted)
    return {
      list,
      of: type.of,
      item,
      index: p.read.has(helpers.index) ? index : undefined,
      takes: lines,
      gives: code,
      leaves: p.leaves > before,
      loop,
    }
  }
  const callback = p.scoped(() => p.within(loop, written))
  p.here = at
  if (first && total) {
    const { name } = total
    const starts = [`var ${name} = ${p.fit(first, total.type)}`]
    const sets = `${name} = ${p.fit(callback.gives, total.type)}`
    p.sets(helpers.total ?? '', first)
    p.sets(helpers.total ?? '', callback.gives)
    const code = run(p, callback, starts, [sets], name)
    return p.variable(helpers.total ?? '', code, total.type)
  }
  const code = short(p, way, callback) ?? long(p, way, callback)
  const { gives: given } = callback
  if (way === 'map') return { ...code, ...originOf(given), blank: blankAs(MARKUP, given) }
  if (way === 'flatMap') return { ...code, ...itemsOf(given), blank: undefined }
  if (way !== 'filter') return { ...code, ...originOf(list), blank: list.blank }
  const all = { ...code, ...itemsOf(list), blank: list.blank }
  if (!keepsPresent(takes, gives, type.of)) return all
  const item = p.fresh('item')
  const there = `${all.code}.map(${item} => ${p.sure({ code: item, type: type.of })})`
  return { ...all, code: there, type: listOf(present(type.of)) }
}

/** Whether a `filter` keeps just what is not missing, as TypeScript finds out as well: `(item) => item !== undefined`. */
function keepsPresent(takes: readonly Step[], gives: Value, of: Type): boolean {
  const empty = missing(of)
  const [take, more] = takes
  if (!empty || of.is === 'nothing' || take?.op !== 'let' || more) return false
  const isItem = (value: Value): boolean =>
    value.op === 'name' && 'name' in value.place && value.place.name === take.place.name
  if (gives.op === 'unary' && gives.operator === '!' && gives.value.op === 'unary')
    return (
      gives.value.operator === '!' &&
      isItem(gives.value.value) &&
      /^(record|list|table)$/.test(present(of).is)
    )
  if (gives.op !== 'compare') return false
  const { operator, left, right } = gives
  const other = isItem(left) ? right : isItem(right) ? left : undefined
  if (other?.op !== 'undefined' && other?.op !== 'null') return false
  return operator === '!=' || (operator === '!==' && other.op === empty)
}

const SHORT: Readonly<Record<string, string>> = { every: 'all', filter: 'filter', some: 'any' }

/** With the operation of Duoryn that does the same, where there is one. */
function short(p: Printer, way: string, callback: Callback): Code | undefined {
  const { list, of, item, index, takes, gives, leaves } = callback
  if (index || leaves) return undefined
  const made = (name: string): string =>
    `${list.code}.${name}(${item} => ${p.block(takes, gives.code)})`
  if (way === 'map') {
    p.typed(listOf(gives.type))
    return { code: made('map'), type: listOf(gives.type) }
  }
  if (way === 'find' && !missing(of) && of.is !== 'never')
    return { code: made('find'), type: maybe(of, 'undefined') }
  const name = SHORT[way]
  return name ? { code: made(name), type: way === 'filter' ? list.type : FLAG } : undefined
}

/** With a loop. */
function long(p: Printer, way: string, callback: Callback): Code {
  const { of, item, gives } = callback
  const out = p.fresh('out')
  const made = (start: string, body: string, type: Type): Code => ({
    code: run(p, callback, [`var ${out} = ${start}`], [body], out),
    type,
  })
  /** The first item that decides. */
  const search = (start: string, test: string, found: string, type: Type): Code =>
    made(start, `if ${test} ${braces([`${out} = ${found}`, 'break'])}`, type)
  switch (way) {
    case 'map':
      return made(p.empty(gives.type), `${out}.push(${gives.code})`, listOf(gives.type))
    case 'filter':
      return made(p.empty(of), `if ${gives.code} ${braces([`${out}.push(${item})`])}`, listOf(of))
    case 'some':
      return search('false', gives.code, 'true', FLAG)
    case 'every':
      return search('true', `(!${gives.code})`, 'false', FLAG)
    case 'find': {
      const type = maybe(of, 'undefined')
      if (of.is === 'never') return p.refuse(DUORYN.unfinished())
      return search(p.none(type), gives.code, p.fit({ code: item, type: of }, type), type)
    }
    case 'findIndex': {
      const index = callback.index ?? p.fresh('at')
      const { code } = {
        code: run(
          p,
          { ...callback, index },
          [`var ${out} = (-1)`],
          [`if ${gives.code} ${braces([`${out} = ${index}`, 'break'])}`],
          out,
        ),
      }
      return wholeNumber(code)
    }
    case 'flatMap': {
      if (gives.type.is !== 'list')
        return made(p.empty(gives.type), `${out}.push(${gives.code})`, listOf(gives.type))
      const inner = p.fresh('item')
      const push = braces([`${out}.push(${inner})`])
      const adds = over(p, inner, iterated(p, gives).code, callback.leaves, push)
      return made(p.empty(gives.type.of), adds, gives.type)
    }
    default:
      return p.refuse(DUORYN.method(way))
  }
}

/** Runs `body` for each item after `starts`, and gives `out`. */
const run = (
  p: Printer,
  callback: Turns,
  starts: readonly string[],
  body: readonly string[],
  out: string,
): string => p.block(turns(p, callback, starts, body), out)

type Turns = Pick<Callback, 'list' | 'item' | 'index' | 'takes' | 'loop'>

/** The loop. `none`: what runs in its place for a list without items. */
function turns(
  p: Printer,
  { list, item, index, takes, loop }: Turns,
  starts: readonly string[],
  body: readonly string[],
  none: readonly string[] = [],
): string[] {
  const all = p.fresh('list')
  const counts = index ? [`${index} += 1`] : []
  return [
    `let ${all} = ${list.code}`,
    ...starts,
    ...(index ? [`var ${index} = 0`] : []),
    `for ${item} in ${all} ${braces([...takes, ...body, ...counts])}`,
    ...(none.length ? [`if ${all}.len == 0 ${braces(none)}`] : []),
    ...passed(loop),
  ]
}

/** `list.map((item) => <li>{item}</li>)` in a page: `write` adds each row to it, and `none` stands for an empty list. */
export function rowsWritten(
  p: Printer,
  { on, helpers, takes, gives, at }: Of<'each'>,
  write: (gives: Value) => string[],
  none: readonly string[] = [],
): string[] {
  const list = listed(p, p.value(on.value), 'map', at)
  const loop: Loop = {}
  return p.scoped(() =>
    p.within(loop, () => {
      const { item, index } = itemNames(p, takes, helpers, list)
      const before = statements(p, takes)
      const body = write(gives)
      const counted = p.read.has(helpers.index) ? index : undefined
      return turns(p, { list, item, index: counted, takes: before, loop }, [], body, none)
    }),
  )
}

/** The value as a list, which no other kind of value is taken for. */
function listed(p: Printer, code: Code, way: string, at: number): Code & { type: ListType } {
  const from = asList(p, there(p, code))
  p.here = at
  // Each of these gives bytes again.
  const isBytes = from.type.is === 'bytes' && !/^(map|filter)$/.test(way)
  const list = isBytes ? byteList(p, from) : from
  const { type } = list
  if (type.is === 'unclear') p.refuse(DUORYN.type(type.what))
  if (type.is !== 'list') return p.refuse(DUORYN.method(way))
  return { ...list, type }
}

type ListType = Extract<Type, { is: 'list' }>

/** Variables for the item and its position, which the callback's parameters are taken from. */
function itemNames(
  p: Printer,
  takes: readonly Step[],
  helpers: Of<'each'>['helpers'],
  list: Code & { type: ListType },
): { item: string; index: string } {
  const [item, index] = [
    p.fresh(nameIn(takes, helpers.item, 'item')),
    p.fresh(nameIn(takes, helpers.index, 'at')),
  ]
  p.hold(helpers.item, { code: item, type: list.type.of, ...originOf(list), blank: list.blank })
  p.hold(helpers.index, wholeNumber(index))
  return { item, index }
}
