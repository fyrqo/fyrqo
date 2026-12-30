/** Calls to other servers in Duoryn: `fetch` and what is read of its answer. The functions are those of `server/calls.duo`. */

import { isLocalDate, setsLocal } from '../targets/dates.ts'
import type { Step, Value } from '../targets/form.ts'
import {
  FLAG,
  FORM,
  JSON_TEXT,
  maybe,
  NUMBER,
  RECEIVED,
  TEXT,
  type Type,
} from '../targets/types.ts'
import { isWritten } from './after.ts'
import { boundTogether, keptBound } from './bound.ts'
import type { Code, Outside } from './code.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { textOf } from './request.ts'
import { DUORYN } from './rules.ts'
import { numeric, type Of } from './values.ts'
import { wholeNumber } from './whole.ts'

/** The constant of the generated main with `server.fetch`. */
export const CALLS = 'CALLS'

/** The methods that ask and change nothing, so that a call may be made once more. */
const ASKS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The record of a call, and the lines before it for headers that are worked out and not sent. */
function asking(p: Printer, value: Of<'fetch'>): [string, string[]] {
  const { method, url, headers, body, ends, at } = value
  p.here = at
  const href = textOf(p, url, 'fetch() of something other than a text')
  const kept: string[] = []
  const given = headers.map(({ name, value, sent }) => {
    const code = textOf(p, value, 'a header that is not a text')
    if (!sent) kept.push(`let ${p.fresh('unsent')} = ${code}`)
    return sent ? [name, code] : undefined
  })
  const sent = given.filter((one) => one !== undefined)
  const names = sent.length
    ? `[${sent.map(([name = '']) => text(name)).join(', ')}]`
    : p.empty(TEXT)
  const values = sent.length ? `[${sent.map(([, code]) => code).join(', ')}]` : p.empty(TEXT)
  const data = body ? `Some(${textOf(p, body, 'a body that is not a text')})` : p.none(TEXT)
  p.done ||= !ASKS.has(method)
  const again = ASKS.has(method) && !outsideOf(p, at).late(at)
  const limit = ends ? `Some(${numeric(p, p.value(ends))})` : p.none(NUMBER)
  const fields = {
    method: text(method),
    href,
    names,
    values,
    body: data,
    ends: limit,
    again: String(again),
  }
  const all = Object.entries(fields).map(([name, code]) => `${name}: ${code}`)
  return [`Asking { ${all.join(', ')} }`, kept]
}

/** `await fetch(url, { method, headers, body })` */
export function fetched(p: Printer, value: Of<'fetch'>): Code {
  const [one, kept] = asking(p, value)
  const code = p.block(kept, p.risky(`callOut(${CALLS}, ${one})`))
  return { code, type: RECEIVED, made: true, own: true }
}

/** TypeScript has one type for the answers of an endpoint and for those of other servers. */
function heard(type: Type): Type {
  if (type.is === 'answer') return RECEIVED
  if (type.is === 'list') return { ...type, of: heard(type.of) }
  if (type.is !== 'record' || !type.tuple) return type
  return { ...type, fields: new Map([...type.fields].map(([name, of]) => [name, heard(of)])) }
}

/** The items of a `Promise.all()`, each a value that is there already, and the lines before them. */
interface Together {
  readonly lines: readonly string[]
  readonly items: readonly Value[]
}

/**
 * `await Promise.all([…])`: what asks other servers goes out at once, and then come the calls on objects of `bindings`. All
 * else is worked out in its order, as nothing in the program waits meanwhile.
 */
function atOnce(p: Printer, { of, at }: Of<'together'>): Together | undefined {
  const { outside } = p.around
  const items = of.op === 'list' ? of.items.map(({ value }) => value) : []
  const isDirect = ({ op }: Value): boolean => op === 'fetch' || op === 'bound'
  const isOut = (value: Value): boolean => outside?.waitsIn(value) === true
  const others = items.filter((value) => !isDirect(value))
  const asks = items.filter((value) => value.op === 'bound' || outside?.actsIn(value))
  if (of.op !== 'list') {
    // One after the other, an error would keep the later ones from what they do.
    if (isOut(of) || outside?.changesIn(of)) p.refuse(DUORYN.together(), at)
    return undefined
  }
  if (asks.length < 2) return undefined
  if (others.some((value) => isOut(value) || outside?.changesIn(value)))
    p.refuse(DUORYN.together(), at)
  const names = new Map(
    items.flatMap((value) => (isDirect(value) ? [[value, p.fresh('answer')]] : [])),
  )
  const fetches = items.flatMap((value) => (value.op === 'fetch' ? [value] : []))
  const askings = fetches.map((value) => asking(p, value))
  const lines = askings.flatMap(([, kept]) => kept)
  if (fetches.length) {
    const all = p.fresh('all')
    const list = askings.map(([one]) => one).join(', ')
    lines.push(`let ${all} = ${p.risky(`callOutAll(${CALLS}, [${list}])`)}`)
    for (const [i, value] of fetches.entries())
      p.hold(names.get(value) ?? '', {
        code: `${all}[${i}]`,
        type: RECEIVED,
        made: true,
        own: true,
      })
  }
  const calls = items.flatMap((value) =>
    value.op === 'bound' ? [[names.get(value) ?? '', value] as const] : [],
  )
  lines.push(...boundTogether(p, new Map(calls)))
  return {
    lines,
    items: items.map((value) => {
      const name = names.get(value)
      return name ? { op: 'helper', name, last: false } : value
    }),
  }
}

/** The list that `Promise.all()` gives. */
export function together(p: Printer, value: Of<'together'>, want: Type | undefined): Code {
  const all = p.shows(false, () => atOnce(p, value))
  if (!all) return p.value(value.of, want)
  const items = all.items.map((one) => ({ spread: false, value: one }))
  const { code, ...is } = p.value({ op: 'list', items, at: value.at }, want && heard(want))
  return { ...is, code: p.block(all.lines, code) }
}

/** `const [user, notes] = await Promise.all([…])`: each is a value of its own, with the JSON that it was made of. */
export function eachTogether(
  p: Printer,
  { name, value: taken }: Extract<Step, { op: 'keep' }>,
): string[] | undefined {
  const value = taken.op === 'items' ? taken.value : undefined
  if (value?.op !== 'together') return undefined
  const { of } = value
  if (of.op !== 'list' || of.items.some(({ spread }) => spread)) return undefined
  const all = atOnce(p, value) ?? { lines: [], items: of.items.map((item) => item.value) }
  const lines = [...all.lines]
  const each = all.items.map((one): Code => {
    if (one.op === 'helper') return p.value(one)
    const code = p.value(one)
    const own = p.fresh('part')
    lines.push(`let ${own} = ${code.whole ?? code.code}`)
    return code.whole ? wholeNumber(own) : { ...code, code: own }
  })
  p.hold(name, { ...p.value({ op: 'undefined' }), each })
  return lines
}

/** What is read of an answer. `want`: the type that the code says its JSON has. */
export function received(p: Printer, value: Of<'received'>, want: Type | undefined): Code {
  p.here = value.at
  const answer = p.value(value.of).code
  switch (value.part) {
    case 'ok':
      return { code: `receivedOk(${answer})`, type: FLAG }
    case 'status':
      return { code: `toFloat(${answer}.status)`, type: NUMBER, whole: `${answer}.status` }
    case 'header':
      return { code: `receivedHeader(${answer}, ${text(value.name)})`, type: maybe(TEXT, 'null') }
    case 'text':
      return { code: `receivedText(${answer})`, type: TEXT }
    case 'form':
      return { code: p.cut(`formOf(${answer})`), type: FORM, made: true, own: true }
    case 'json':
      // The JavaScript, which says what is wrong with the body of a request, may do so only when nothing is done yet.
      if (value.of.op === 'request' && outsideOf(p, value.at).late(value.at))
        p.refuse(DUORYN.askedAgain(), value.at)
      return typed(p, passed(p, answer, value.at), want, value.at)
  }
}

/** The text of the JSON as `JSON.stringify(await answer.json())` has it. */
const passed = (p: Printer, answer: string, at: number): string =>
  p.risky(p.js('js_passed', answer, String(!outsideOf(p, at).late(at))))

/**
 * JSON as the type that the code says it has. TypeScript can't check that and JavaScript does not: where it is wrong, the
 * JavaScript goes on with what it got, so it has to do all of it.
 */
function typed(p: Printer, code: string, want: Type | undefined, at: number): Code {
  if (!want || want.is === 'unclear' || want.is === 'json') return { code, type: JSON_TEXT }
  p.typed(want, at)
  if (outsideOf(p, at).late(at)) p.refuse(DUORYN.askedAgain(), at)
  const reader = outsideOf(p, at).reader(want, at)
  return { code: p.risky(`${reader}(${code})`), type: want, made: false, own: true }
}

/** `JSON.parse(text)` with the type that the code says it has. */
export function parsedJson(p: Printer, from: string, want: Type | undefined, at: number): Code {
  if (!p.around.outside || !want || /^(unclear|json)$/.test(want.is))
    return p.refuse(DUORYN.type('`any`'))
  p.typed(want, at)
  const json = p.cut(p.js('js_parsed', from))
  const code = p.cut(`${p.around.outside.reader(want, at)}(${json})`)
  return { code, type: want, made: false, own: true }
}

export const outsideOf = (p: Printer, at: number): Outside =>
  p.around.outside ?? p.refuse(DUORYN.waits(), at)

/** `const answer = await fetch(url)` and `const user: User = await answer.json()`. `says`: the type of the name. */
export function keptOutside(
  p: Printer,
  name: string,
  value: Value,
  says: Type,
): string[] | undefined {
  if (value.op === 'bound') return keptBound(p, name, value, says)
  if (value.op === 'fetch') {
    const { code, type } = fetched(p, value)
    const answer = p.fresh(name)
    p.hold(name, { code: answer, type, made: true, own: true })
    return [`let ${answer} = ${code}`]
  }
  if (value.op !== 'received' || value.part !== 'json') return undefined
  p.here = value.at
  const from = p.fresh('json')
  const lines = [`let ${from} = ${passed(p, p.value(value.of).code, value.at)}`]
  const { code, ...is } = typed(p, from, says, value.at)
  if (is.type.is === 'json') {
    p.hold(name, { code: from, ...is })
    return lines
  }
  const own = p.fresh(name)
  p.hold(name, { code: own, ...is })
  return [...lines, `let ${own} = ${code}`]
}

/** What an operation does outside of the program. */
export type Deed =
  /** It asks another server for something, which may be done once more. */
  | 'asks'
  /** It has another server do something, which must be done once. */
  | 'sends'
  /** It asks an object of `bindings`, which nothing else waits for (`bound.ts`). */
  | 'gets'
  /** The same, and it changes something, which must be done once. */
  | 'changes'
  /** It reads JSON, which may be what only JavaScript can have. */
  | 'reads'
  /** It looks at a clock, or at what the request has. */
  | 'looks'
  /** It reads a variable of the environment, which stays the same while the program runs. */
  | 'env'
  /** It reads a constant that the JavaScript beside the program gave. */
  | 'given'
  /** It calls a function that is a value, which may do any of these. */
  | 'applies'
  /** It says something in the language of the request. */
  | 'speaks'
  /** It reads the form that was sent. */
  | 'forms'

/** Whether it must be done once. */
export const isOnce = (deed: Deed): boolean => deed === 'sends' || deed === 'changes'

/** Whether other servers have to do with it. */
export const isOutside = (deed: Deed): boolean =>
  !/^(looks|env|given|applies|speaks|forms)$/.test(deed)

const CLOCKS: ReadonlySet<unknown> = new Set(['Date.now', 'performance.now'])

/** What of a session may be something that only the JavaScript can give. */
const ONLY_SOME: ReadonlySet<unknown> = new Set(['session', 'sessionId'])

export function deedOf(form: object): Deed | undefined {
  const op: unknown = Reflect.get(form, 'op')
  // A new id is another one each time, as the time is, and the cookie with what a reader has chosen.
  if (op === 'bytes' && Reflect.get(form, 'way') === 'random') return 'looks'
  if (op === 'randomId' || op === 'preference') return 'looks'
  // Its line is kept until the answer is there, so that it is in the log once.
  if (op === 'log' || op === 'audit') return 'looks'
  // The time zone is one of the machine.
  if (op === 'date') return Reflect.get(form, 'way') === 'parts' ? 'env' : undefined
  if (op === 'dateSet') return setsLocal(String(Reflect.get(form, 'name'))) ? 'env' : undefined
  if (op === 'dateMethod') return isLocalDate(Reflect.get(form, 'name')) ? 'env' : undefined
  if (op === 'spoken') return Reflect.get(form, 'way') === 'escaped' ? undefined : 'speaks'
  if (op === 'builtin') return CLOCKS.has(Reflect.get(form, 'name')) ? 'looks' : undefined
  if (op === 'apply' || (op === 'matching' && !isWritten(Reflect.get(form, 'by')))) return 'applies'
  if (op === 'fetch') return ASKS.has(String(Reflect.get(form, 'method'))) ? 'asks' : 'sends'
  if (op === 'bound') return Reflect.get(form, 'asks') === true ? 'gets' : 'changes'
  const part: unknown = Reflect.get(form, 'part')
  if (op === 'request' && part === 'sessionAge') return 'looks'
  if (op === 'request' && part === 'env') return 'env'
  if (op === 'received' && part === 'form') return 'forms'
  const reads = op === 'received' ? part === 'json' : op === 'request' && ONLY_SOME.has(part)
  return reads ? 'reads' : undefined
}
