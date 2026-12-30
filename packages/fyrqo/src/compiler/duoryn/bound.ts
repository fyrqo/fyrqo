/** Calls on an object that a package has in Duoryn as well: `await ctx.platform.env.DB.collection('users').get(id)`. */

import type { Value } from '../targets/form.ts'
import { JSON_TEXT, maybe, missing, nothing, present, type Type } from '../targets/types.ts'
import { type Code, NOTHING } from './code.ts'
import { jsonOfItem } from './json.ts'
import { text } from './names.ts'
import { holdsDate } from './origin.ts'
import { outsideOf } from './outside.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { heldUntyped } from './untyped.ts'
import type { Of } from './values.ts'

/** Whether the JavaScript may do all of the route again when the program can't go on after this call. */
const mayRepeat = (p: Printer, { asks, at }: Of<'bound'>): boolean =>
  asks && !outsideOf(p, at).late(at)

/** An argument as JSON. What JSON can't hold as it is, the JavaScript passes on. */
function argument(p: Printer, value: Value): string {
  if (value.op === 'undefined') return text('null')
  const code = p.shown(value)
  if (holdsDate(code.type)) p.refuse(DUORYN.type('a `Date` for an object of `bindings`'))
  return jsonOfItem(p, code)
}

/** The call, which gives the text of JSON, or an empty one for `undefined`, or an error. */
function boundResult(p: Printer, value: Of<'bound'>): string {
  p.here = value.at
  const name = p.around.outside?.bound(value.to) ?? p.refuse(DUORYN.waits(), value.at)
  const lists = value.args.map((list) => {
    const all = list.map((one) => argument(p, one))
    return all.length ? `"[" + ${all.join(' + "," + ')} + "]"` : '"[]"'
  })
  p.done ||= !value.asks
  const given = `"[" + ${lists.join(' + "," + ')} + "]"`
  return `${name}(${text(value.path)}, ${given}, ${mayRepeat(p, value)})`
}

/** The same, where an error is thrown. */
export const boundCall = (p: Printer, value: Of<'bound'>): string => p.risky(boundResult(p, value))

/** The JSON that the call gave as a `type`, from the variables `raw` with its text and `json` with that as JavaScript has it. */
function read(p: Printer, value: Of<'bound'>, raw: string, json: string, type: Type): Code {
  if (type.is === 'unclear' || type.is === 'json') return { code: json, type: JSON_TEXT }
  p.typed(type, value.at)
  const { reader } = outsideOf(p, value.at)
  const made = (of: Type): string => sure(p, value, `${reader(of, value.at)}(${json})`)
  if (type.is !== 'maybe' || missing(type) === 'null')
    return { code: made(type), type, made: false, own: true }
  // An empty text is `undefined`. Whether one that may be `null` as well is, no type here tells.
  if (missing(type) === 'either') p.refuse(DUORYN.whichMissing())
  const of = present(type)
  const code = `(if ${raw} == "" { ${p.none(of)} } else { Some(${made(of)}) })`
  return { code, type, made: false, own: true }
}

/** `code`, whose error sends the request to the JavaScript as long as nothing is done that must be done once. */
const sure = (p: Printer, value: Of<'bound'>, code: string): string =>
  p.risky(mayRepeat(p, value) ? code : p.js('js_done', code))

/** The lines that read what the `call` gives, with the names of the two texts. */
function called(p: Printer, value: Of<'bound'>, call: string) {
  const [raw, json] = [p.fresh('raw'), p.fresh('json')]
  const lines = [`let ${raw} = ${call}`, `let ${json} = ${sure(p, value, p.js('js_plainly', raw))}`]
  return { lines, raw, json }
}

/** What the package says that the call gives, or what the code around it takes. */
function typeOf(p: Printer, value: Of<'bound'>, want: Type | undefined): Type {
  const says = p.around.types.at(value.says)
  return (says?.is === 'unclear' ? want : (says ?? want)) ?? JSON_TEXT
}

/** The value of the call. `want`: the type that the code around it takes, for a call that says none itself. */
export function boundValue(p: Printer, value: Of<'bound'>, want: Type | undefined): Code {
  const type = typeOf(p, value, want)
  if (type.is === 'nothing')
    return { code: p.after(boundCall(p, value), NOTHING), type: nothing('undefined') }
  const { lines, raw, json } = called(p, value, boundCall(p, value))
  if (p.writesJson) {
    // Nothing has to be read where only its JSON counts.
    const isThere = type.is !== 'json' && missing(type) !== 'undefined'
    const some = isThere ? json : `(if ${raw} == "" { None<Text>() } else { Some(${json}) })`
    return { code: p.block(lines, some), type: isThere ? JSON_TEXT : maybe(JSON_TEXT, 'undefined') }
  }
  const { code, ...is } = read(p, value, raw, json, type)
  return { ...is, code: p.block(lines, code) }
}

/** `const user = await DB.collection('users').get(id)`, whose JSON is kept: it is what `json(user)` sends. */
export function keptBound(
  p: Printer,
  name: string,
  value: Of<'bound'>,
  want: Type | undefined,
  call = boundCall(p, value),
): string[] {
  const type = typeOf(p, value, want)
  if (type.is === 'nothing') {
    p.hold(name, { code: NOTHING, type: nothing('undefined') })
    return [`let _ = ${call}`]
  }
  const { lines, raw, json } = called(p, value, call)
  const { code, ...is } = read(p, value, raw, json, type)
  const own = p.fresh(name)
  if (is.type.is === 'json') {
    const held = heldUntyped(p, own, raw, json)
    p.hold(name, held.code)
    return [...lines, held.line]
  }
  p.hold(name, { code: own, ...is })
  return [...lines, `let ${own} = ${code}`]
}

/** The calls of a `Promise.all()`, by their places in it: all are made, and then the first error is thrown. */
export function boundTogether(p: Printer, calls: ReadonlyMap<string, Of<'bound'>>): string[] {
  const results = [...calls].map(([name, value]) => {
    const result = p.fresh('result')
    return { name, value, result, line: `let ${result} = ${boundResult(p, value)}` }
  })
  return [
    ...results.map(({ line }) => line),
    ...results.flatMap(({ name, value, result }) =>
      keptBound(p, name, value, undefined, p.risky(result)),
    ),
  ]
}
