/** Calls to other servers in Duoryn: `fetch` and what is read of its answer. The functions are those of `server/calls.duo`. */

import { FLAG, JSON_TEXT, maybe, NUMBER, RECEIVED, TEXT, type Type } from '../targets/types.ts'
import { isWritten } from './after.ts'
import type { Code, Outside } from './code.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { textOf } from './request.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'

/** The constant of the generated main with `server.fetch`. */
export const CALLS = 'CALLS'

/** The methods that ask and change nothing, so that a call may be made once more. */
const ASKS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** `await fetch(url, { method, headers, body })` */
export function fetched(p: Printer, { method, url, headers, body, at }: Of<'fetch'>): Code {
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
  const again = ASKS.has(method) && !outsideOf(p, at).late(at)
  const call = `callOut(${CALLS}, ${text(method)}, ${href}, ${names}, ${values}, ${data}, ${again})`
  return { code: p.block(kept, p.risky(call)), type: RECEIVED, made: true, own: true }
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

const outsideOf = (p: Printer, at: number): Outside =>
  p.around.outside ?? p.refuse(DUORYN.waits(), at)

/** `const answer = await fetch(url)` and `const user: User = await answer.json()`. `says`: the type of the name. */
export function keptOutside(
  p: Printer,
  name: string,
  value: Of<'fetch' | 'received'>,
  says: Type,
): string[] | undefined {
  if (value.op === 'fetch') {
    const { code, type } = fetched(p, value)
    const answer = p.fresh(name)
    p.hold(name, { code: answer, type, made: true, own: true })
    return [`let ${answer} = ${code}`]
  }
  if (value.part !== 'json') return undefined
  p.here = value.at
  const from = p.fresh('json')
  const lines = [`let ${from} = ${passed(p, p.value(value.of).code, value.at)}`]
  const { code, ...is } = typed(p, from, says, value.at)
  if (is.type.is === 'json') {
    p.hold(name, { code: from, ...is })
    return lines
  }
  const own = p.fresh(name)
  p.hold(name, { code: own, ...is, from })
  return [...lines, `let ${own} = ${code}`]
}

/** What an operation does outside of the program. */
export type Deed =
  /** It asks another server for something, which may be done once more. */
  | 'asks'
  /** It has another server do something, which must be done once. */
  | 'sends'
  /** It reads JSON, which may be what only JavaScript can have. */
  | 'reads'
  /** It looks at a clock. */
  | 'looks'
  /** It reads a variable of the environment, which stays the same while the program runs. */
  | 'env'
  /** It reads a constant that the JavaScript beside the program gave. */
  | 'given'
  /** It calls a function that is a value, which may do any of these. */
  | 'applies'
  /** It says something in the language of the request. */
  | 'speaks'

/** Whether other servers have to do with it. */
export const isOutside = (deed: Deed): boolean => !/^(looks|env|given|applies|speaks)$/.test(deed)

const CLOCKS: ReadonlySet<unknown> = new Set(['Date.now', 'performance.now'])

/** What of a session may be something that only the JavaScript can give. */
const ONLY_SOME: ReadonlySet<unknown> = new Set(['session', 'sessionId'])

export function deedOf(form: object): Deed | undefined {
  const op: unknown = Reflect.get(form, 'op')
  // A new id is another one each time, as the time is.
  if (op === 'randomId') return 'looks'
  if (op === 'spoken') return Reflect.get(form, 'way') === 'escaped' ? undefined : 'speaks'
  if (op === 'builtin') return CLOCKS.has(Reflect.get(form, 'name')) ? 'looks' : undefined
  if (op === 'apply' || (op === 'matching' && !isWritten(Reflect.get(form, 'by')))) return 'applies'
  if (op === 'fetch') return ASKS.has(String(Reflect.get(form, 'method'))) ? 'asks' : 'sends'
  const part: unknown = Reflect.get(form, 'part')
  if (op === 'request' && part === 'sessionAge') return 'looks'
  if (op === 'request' && part === 'env') return 'env'
  const reads = op === 'received' ? part === 'json' : op === 'request' && ONLY_SOME.has(part)
  return reads ? 'reads' : undefined
}
