/**
 * Values that keep the JSON they were made of. An object from another server or from an object of `bindings` may have
 * more fields than its type says, and `json(user)` sends them all. So the program has the text beside the value, also
 * when a function of the app gives it, or an object or a list around it.
 */

import { PortableError } from '../targets/errors.ts'
import type { Fn, Step, Value } from '../targets/form.ts'
import { JSON_TEXT, maybe, missing, present, same, TEXT, type Type } from '../targets/types.ts'
import { call } from './calls.ts'
import type { Code } from './code.ts'
import { rowsWritten } from './each.ts'
import { jsonOfItem } from './json.ts'
import { holdsRecord, made, own } from './origin.ts'
import { atOnce, keptOutside } from './outside.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'
import { wholeNumber } from './whole.ts'

/** What the constants of a function are, by their names in the form. */
type Names = ReadonlyMap<string, Value>
/** Whether the function at a path gives its JSON as well. */
type Keeps = (path: string) => boolean

/** `rows.map((row) => userOf(row.id))` */
const isMap = (value: Value): value is Of<'each'> => value.op === 'each' && value.way === 'map'

/** The values of an object or a list that is written out, without what is spread into it. */
function itemsOf(value: Value): readonly Value[] | undefined {
  if (value.op === 'list')
    return value.items.some(({ spread }) => spread) ? undefined : value.items.map((i) => i.value)
  if (value.op !== 'record') return undefined
  const isPlain = value.parts.every(
    (part) => 'fields' in part && part.fields.every(({ name }) => typeof name === 'string'),
  )
  const fields = value.parts.flatMap((part) => ('fields' in part ? part.fields : []))
  return isPlain ? fields.map((field) => field.value) : undefined
}

/** The value of a constant that `value` names, also one of `const [user, notes] = await Promise.all([…])`. */
function named(value: Value, names: Names): Value | undefined {
  if (value.op === 'helper') return names.get(value.name)
  if (value.op === 'name') return 'name' in value.place ? names.get(value.place.name) : undefined
  if (value.op !== 'field') return undefined
  const all = named(value.of, names)
  const from = all?.op === 'items' ? all.value : undefined
  return from?.op === 'together' ? itemsOf(from.of)?.[Number(value.name)] : undefined
}

/** Whether `value` has JSON from outside in it that the program can keep. */
function brings(value: Value, names: Names, keeps: Keeps): boolean {
  const some = (of: Value): boolean => brings(of, names, keeps)
  if (value.op === 'bound') return true
  if (value.op === 'received') return value.part === 'json'
  if (value.op === 'call') return keeps(value.to)
  if (value.op === 'together') return some(value.of)
  if (value.op === 'each') return isMap(value) && some(value.gives)
  if (value.op === 'choice') return some(value.then) || some(value.otherwise)
  if (value.op === 'logical') return value.operator === '??' && some(value.left)
  const is = named(value, names)
  return is ? some(is) : (itemsOf(value)?.some(some) ?? false)
}

/** The statements in one, those of callbacks aside. */
function stepsIn(step: Step): readonly Step[] {
  switch (step.op) {
    case 'group':
    case 'block':
    case 'loop':
    case 'while':
      return step.steps
    case 'if':
      return [...step.then, ...(step.otherwise ?? [])]
    case 'switch':
      return step.cases.flatMap(({ steps }) => steps)
    case 'try':
      return [...step.steps, ...(step.caught?.steps ?? []), ...(step.finally ?? [])]
    default:
      return []
  }
}

/** Whether what `fn` gives is JSON from outside, or has some in it. */
export function bringsJson({ body: { takes, does } }: Fn, keeps: Keeps): boolean {
  const names = new Map<string, Value>()
  const given: Value[] = 'gives' in does ? [does.gives] : []
  const walk = (step: Step): void => {
    if (step.op === 'let' && !step.changes) names.set(step.place.name, step.value)
    if (step.op === 'keep') names.set(step.name, step.value)
    if (step.op === 'return' && step.ending.from !== 'body') given.push(step.value)
    stepsIn(step).forEach(walk)
  }
  takes.forEach(walk)
  if ('steps' in does) does.steps.forEach(walk)
  return given.some((value) => brings(value, names, keeps))
}

/** Whether functions may give `type` with its JSON. */
export const mayKeep = (type: Type): boolean =>
  holdsRecord(type) && type.is !== 'unclear' && missing(type) !== 'either'

/** Operations that give the same each time, however often they are written. */
const STEADY =
  /^(undefined|null|boolean|number|text|name|helper|template|compare|unary|logical|choice|field|list|record)$/

/** Whether `value` is made of constants of the function alone. */
function steady(value: Value): boolean {
  if (!STEADY.test(value.op) || (value.op === 'name' && value.changes)) return false
  const parts = (of: unknown): boolean => {
    if (typeof of !== 'object' || of === null) return true
    if ('op' in of) return isValue(of) && steady(of)
    return Object.values(of).every(parts)
  }
  return Object.values(value).every(parts)
}
const isValue = (of: object): of is Value => 'op' in of

/**
 * Whether the program has the JSON of `value`, or of something in it, that came from outside. `names`: false for what a
 * loop gives, whose variables are not there yet.
 */
function hasJson(p: Printer, value: Value, names = true): boolean {
  switch (value.op) {
    case 'together':
      return hasJson(p, value.of, names)
    case 'each':
      return isMap(value) && hasJson(p, value.gives, false)
    case 'bound':
      return true
    case 'received':
      return value.part === 'json'
    case 'call':
      return p.around.called(value.to, value.at).whole !== undefined
    case 'choice':
      return hasJson(p, value.then, names) || hasJson(p, value.otherwise, names)
    case 'logical':
      return value.operator === '??' && hasJson(p, value.left, names)
    case 'name':
    case 'helper':
      return names && p.value(value).from !== undefined
    case 'field':
      return names && /^(name|helper)$/.test(value.of.op) && p.value(value.of).each !== undefined
        ? p.value(value).from !== undefined
        : false
    default:
      return itemsOf(value)?.some((one) => hasJson(p, one, names)) ?? false
  }
}

/** What a function gave that keeps its JSON, or a constant with the record for that. */
const wholeOf = (kept: string, type: Type): Code => ({
  code: `${kept}.value`,
  type,
  made: false,
  own: true,
  from: `${kept}.json`,
})

/** The value of a call whose function gives its JSON as well. */
export function keptCall(p: Printer, code: string, type: Type): Code {
  if (!p.writesJson) return { code: `${code}.value`, type, made: false, own: true }
  if (missing(type) !== 'undefined') return { code: `${code}.json`, type: JSON_TEXT }
  const kept = p.fresh('kept')
  const { from = '', ...value } = wholeOf(kept, type)
  const some = p.match(value, () => `Some(${from})`, 'None<Text>()')
  return { code: p.block([`let ${kept} = ${code}`], some), type: maybe(JSON_TEXT, 'undefined') }
}

/** `value` with a variable for each part that may only be worked out once, and the lines of those. */
function hoisted(p: Printer, value: Value, want: Type | undefined): [Value, string[]] {
  const lines: string[] = []
  const type = want && present(want)
  const fields = type?.is === 'record' ? type.fields : undefined
  const part = (of: Value, want: Type | undefined): Value => {
    if (steady(of)) return of
    const name = p.fresh('part')
    const inner = itemsOf(of) ? hoisted(p, of, want) : undefined
    if (inner) {
      lines.push(...inner[1])
      return inner[0]
    }
    if (hasJson(p, of)) {
      const says = want ?? typeOf(p, of)
      lines.push(...(keptOutside(p, name, of, says) ?? keptWhole(p, name, of, says)))
    } else {
      const code = p.value(of, want)
      const own = p.fresh('part')
      lines.push(`let ${own} = ${code.whole ?? code.code}`)
      p.hold(name, code.whole ? { ...wholeNumber(own) } : { ...code, code: own })
    }
    return { op: 'helper', name, last: false }
  }
  if (value.op === 'list') {
    const each = (i: number): Type | undefined =>
      type?.is === 'list' ? type.of : fields?.get(String(i))
    const items = value.items.map((item, i) => ({ ...item, value: part(item.value, each(i)) }))
    return [{ ...value, items }, lines]
  }
  if (value.op !== 'record') return [part(value, want), lines]
  const parts = value.parts.map((one) =>
    'fields' in one
      ? {
          fields: one.fields.map(({ name, value: of }) => ({
            name,
            value: part(of, typeof name === 'string' ? fields?.get(name) : undefined),
          })),
        }
      : one,
  )
  return [{ ...value, parts }, lines]
}

/** The JSON of `value`, of which nothing else is needed. */
function jsonText(p: Printer, value: Value): string {
  const other = (of: Value): string => p.scoped(() => jsonText(p, of))
  if (value.op === 'choice' && value.test.op !== 'isError')
    return `(if ${p.test(value.test)} { ${other(value.then)} } else { ${other(value.otherwise)} })`
  if (value.op === 'logical' && value.operator === '??' && hasJson(p, value.left)) {
    const [left, lines] = hoisted(p, value.left, undefined)
    const first = p.value(left)
    const some = (code: Code): string => first.from ?? jsonOfItem(p, code)
    const is = missing(first.type) ? p.match(first, some, other(value.right)) : some(first)
    return p.block(lines, is)
  }
  if (isMap(value) && hasJson(p, value)) {
    const all = p.fresh('all')
    const rows = rowsWritten(p, value, (of) => [`${all}.push(${jsonText(p, of)})`])
    return p.block([`var ${all} = ${p.empty(TEXT)}`, ...rows], listed(all))
  }
  return jsonOfItem(p, p.shown(value))
}

/** The JSON of a list, whose items the variable `all` has as JSON. */
const listed = (all: string): string => `("[" + ${all}.join(",") + "]")`

/** The same for the places where only the JSON of an object or a list counts, when a part of `value` has its own. */
export function shownJson(p: Printer, value: Value): Code | undefined {
  const isOne = value.op === 'choice' || value.op === 'logical' || isMap(value)
  if (!isOne || !hasJson(p, value)) return undefined
  return { code: p.shows(false, () => jsonText(p, value)), type: JSON_TEXT, made: true, own: true }
}

/** What the function of a call gives. */
const typeOf = (p: Printer, value: Value): Type =>
  value.op === 'call' ? p.around.called(value.to, value.at).gives : JSON_TEXT

/** The record of `value` as a `type` with its JSON. It refuses one that has something from outside without that. */
function whole(p: Printer, value: Value, type: Type): string {
  if (value.op === 'choice' && value.test.op !== 'isError') {
    const side = (of: Value): string => p.scoped(() => whole(p, of, type))
    return `(if ${p.test(value.test)} { ${side(value.then)} } else { ${side(value.otherwise)} })`
  }
  const record = (code: Code, json: string): string => {
    if (!own(code)) p.around.shares()
    return `${p.around.whole(type)} { value: ${p.fit(code, type)}, json: ${json} }`
  }
  if (value.op === 'logical' && value.operator === '??' && hasJson(p, value.left)) {
    const [left, lines] = hoisted(p, value.left, undefined)
    const first = p.value(left)
    const other = (): string => p.scoped(() => whole(p, value.right, type))
    const some = (code: Code): string => record(code, first.from ?? jsonOfItem(p, code))
    return p.block(lines, missing(first.type) ? p.match(first, some, other()) : some(first))
  }
  if (value.op === 'together') {
    const all = atOnce(p, value)
    if (!all) return whole(p, value.of, type)
    const items = all.items.map((one) => ({ spread: false, value: one }))
    return p.block(all.lines, whole(p, { op: 'list', items, at: value.at }, type))
  }
  if (isMap(value) && type.is === 'list' && hasJson(p, value)) {
    const [all, texts, one] = [p.fresh('all'), p.fresh('texts'), p.fresh('one')]
    const rows = rowsWritten(p, value, (of) => [
      `let ${one} = ${whole(p, of, type.of)}`,
      `${all}.push(${one}.value)`,
      `${texts}.push(${one}.json)`,
    ])
    const lines = [`var ${all} = ${p.empty(type.of)}`, `var ${texts} = ${p.empty(TEXT)}`, ...rows]
    return p.block(lines, record({ code: all, type, own: true }, listed(texts)))
  }
  const [is, lines] = hoisted(p, value, type)
  const code = p.value(is, type)
  if (code.from) return p.block(lines, record(code, code.from))
  if (hasJson(p, is)) return p.block(lines, record(code, jsonOfItem(p, p.shown(is))))
  if (!made(code)) p.refuse(DUORYN.outsideFields())
  const name = p.fresh('own')
  const kept: Code = { code: name, type, made: true, own: own(code) }
  return p.block(
    [...lines, `let ${name} = ${p.fit(code, type)}`],
    record(kept, jsonOfItem(p, kept)),
  )
}

/** `const user = await userOf(id)` and the like as the constant `name`, which has the JSON beside the value. */
function keptWhole(p: Printer, name: string, value: Value, type: Type): string[] {
  const kept = p.fresh(name)
  const gives = value.op === 'call' ? p.around.called(value.to, value.at).gives : type
  const is = p.shows(false, () =>
    value.op === 'call' ? call(p, value, true).code : whole(p, value, type),
  )
  const code = wholeOf(kept, gives)
  const lines = [`let ${kept} = ${is}`]
  if (same(gives, type)) {
    p.hold(name, code)
    return lines
  }
  const own = p.fresh(name)
  p.hold(name, { ...code, code: own, type })
  return [...lines, `let ${own} = ${p.fit(code, type)}`]
}

/** What a function gives that keeps its JSON, or nothing when that has no form: then no value of the function has it. */
export function wholeGiven(p: Printer, value: Value, gives: Type): string | undefined {
  return orNothing(
    () => whole(p, value, gives),
    () => p.around.scatters(),
  )
}

/** What `write` gives, or nothing after `lost` when it finds something without a form. */
function orNothing<T>(write: () => T, lost: () => void): T | undefined {
  try {
    return write()
  } catch (error) {
    if (!(error instanceof PortableError)) throw error
    lost()
    return undefined
  }
}

/** The lines of a constant whose JSON the program has, or nothing for any other. `says`: the type of the name. */
export function keptJson(p: Printer, name: string, value: Value, says: Type): string[] | undefined {
  // `(await answer.json()) as User`
  const from = value.op === 'claimed' && value.value.op === 'received' ? value.value : value
  const outside = keptOutside(p, name, from, says)
  if (outside) return outside
  if (value.op === 'name' || value.op === 'helper' || !mayKeep(says) || !hasJson(p, value))
    return undefined
  // Where its JSON has no form, that matters only to code that asks for it.
  return orNothing(
    () => keptWhole(p, name, value, says),
    () => undefined,
  )
}
