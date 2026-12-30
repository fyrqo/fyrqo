/** What an endpoint reads of its request, and what it answers. The names are those of `server/server.duo`. */

import { REDIRECT_STATUS } from '#config/defaults'
import { isCookieName } from '#config/http'
import { NOT_HERE } from '../rust/request.ts'
import type { Value } from '../targets/form.ts'
import {
  ANSWER,
  FLAG,
  HEADERS,
  listOf,
  maybe,
  missing,
  NEVER,
  present,
  RECEIVED,
  SEARCH,
  TEXT,
  type Type,
  typeText,
  ADDRESS as URL,
} from '../targets/types.ts'
import { askedPart, isAddress } from './addresses.ts'
import { sentPart } from './after.ts'
import { type Code, unread } from './code.ts'
import { isContextCall } from './contexts.ts'
import { SHOWN } from './errors.ts'
import { headersGiven } from './headers.ts'
import { localRead } from './hooks.ts'
import { json, jsonBody } from './json.ts'
import { text } from './names.ts'
import { own } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName, typeCode } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { isSession, ofSession } from './session.ts'
import { braces } from './steps.ts'
import { numeric, type Of } from './values.ts'
import { wholeNumber } from './whole.ts'

/** The parameter of a compiled endpoint with its request. */
export const REQUEST = '_ctx'

const FROM = {
  param: 'askedParam',
  query: 'askedQuery',
  queryAll: 'askedQueries',
  header: 'askedHeader',
  cookie: 'askedCookie',
  env: 'askedEnv',
} as const

/** What the record of a request has under the same name. */
const FIELDS = { path: true, place: true, method: true, id: true, route: true } as const

const isField = (part: string): part is keyof typeof FIELDS => Object.hasOwn(FIELDS, part)

/** What the page of an error gets of it. */
export const failure = ({ of }: Of<'failure'>): Code =>
  of === 'status'
    ? wholeNumber(`failedStatus(${REQUEST})`)
    : { code: `failedText(${REQUEST})`, type: TEXT }

export function requested(p: Printer, of: Of<'request'>): Code {
  const { part, name, at } = of
  if (isField(part)) return { code: `${REQUEST}.${part}`, type: TEXT }
  if (part === 'local') return localRead(p, name, at)
  if (part === 'response' || part === 'status' || part === 'ok' || part === 'sent')
    return sentPart(p, part, name)
  if (isSession(part)) return ofSession(p, part, name, at)
  if (part === 'headers') return { code: 'askedHeaders()', type: HEADERS, made: true, own: true }
  if (part === 'params') return paramsOf(p, at)
  if (part === 'body') return { code: `askedBody(${REQUEST})`, type: RECEIVED }
  if (part === 'url') return { code: REQUEST, type: URL, live: true }
  if (part === 'searchParams') return { code: REQUEST, type: SEARCH, live: true }
  if (isAddress(part)) return { code: askedPart(part, REQUEST), type: TEXT }
  if (part === 'cookie' && !isCookieName(name))
    return p.refuse(DUORYN.builtin(`cookies.get(${text(name)})`))
  // What the app says a variable is: one that is no text comes from a host of its own.
  if (part === 'env' && present(p.around.types.at(at) ?? NEVER).is !== 'text')
    return p.refuse(DUORYN.builtin(`ctx.platform.env.${name} that is no text`))
  const said = of.by ? textOf(p, of.by, 'a name that is no text') : text(name)
  if (part === 'queryAll') return { code: `${FROM[part]}(${said})`, type: listOf(TEXT) }
  const absent = part === 'query' || part === 'header' ? 'null' : 'undefined'
  const type: Type = maybe(TEXT, absent)
  const given = part === 'param' ? `${REQUEST}, ` : ''
  const asked = `${FROM[part]}(${given}${said})`
  const code: Code = { code: part === 'cookie' ? noted(p, asked) : asked, type }
  // Code may have tested one of these before, but no call of `get()`.
  return part === 'param' || part === 'env' ? p.narrowed(code, at, false) : code
}

/** `ctx.params` as an object. */
function paramsOf(p: Printer, at: number): Code {
  const type = p.around.types.at(at)
  if (type?.is !== 'record')
    return p.refuse(DUORYN.builtin('`ctx.params` of a route without types'))
  const fields = [...type.fields].map(([name, of]) => {
    // `Object.keys()` names one that the path leaves out, or not.
    if (of.is !== 'text') p.refuse(DUORYN.builtin('`ctx.params` with a part that may be missing'))
    return `${fieldName(name)}: askedParam(${REQUEST}, ${text(name)}).getOr("")`
  })
  const code = `${typeCode(p.around, type)} { ${fields.join(', ')} }`
  return { code, type, made: true, own: true }
}

/** `get()`, `has()` and `getAll()` of a form. */
export function posted(p: Printer, on: Code, { way, key }: Of<'entry'>): Code {
  const name = textOf(p, key, 'a name that is no text')
  if (way === 'getAll') return { code: `formTexts(${on.code}, ${name})`, type: listOf(TEXT) }
  const found = `formText(${on.code}, ${name})`
  if (way === 'has') return { code: `${found}.isSome()`, type: FLAG }
  return { code: found, type: maybe(TEXT, 'null') }
}

/** The cookie that `asked` gives. An answer that is made after one was found is the visitor's own, which caches are told. */
function noted(p: Printer, asked: string): string {
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  p.risks++
  const found = p.fresh('found')
  return `(match ${asked} { Some(${found}) { ${p.answers()}.own = true; Some(${found}) } None { None<Text>() } })`
}

/** `ctx.cookies.set(…)` and `.delete(…)`. The header goes on whatever answer follows, also on that of an error. */
export function cookieSet(p: Printer, cookie: Of<'setCookie'>): string[] {
  p.here = cookie.at
  if (p.gives?.is === 'leaving') p.refuse(DUORYN.lateCookie())
  const value = cookie.value ? textOf(p, cookie.value, 'cookies.set() of no text') : '""'
  const age = cookie.maxAge && numeric(p, p.value(cookie.maxAge))
  const rest = text(cookie.rest)
  const all = age ? `"; Max-Age=" + ${p.js('js_number', `floor(${age})`)} + ${rest}` : rest
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  return [`${p.answers()} = setCookie(${p.answers()}, ${text(cookie.name)}, ${value}, ${all})`]
}

/** Refuses a header that makes a page of an answer, or that `security.report` compares on one. */
export function compared(p: Printer, name: string, value: Value): void {
  const { compared: names, page } = p.around
  if (!names) return
  const other = value.op === 'text' && !/^\s*text\/html/i.test(value.value)
  const forPages = page || p.gives?.is === 'passed' || p.gives?.is === 'leaving'
  if (name === 'content-type' ? !other : forPages && names.has(name))
    p.refuse(DUORYN.comparedHeader(name))
}

/** `ctx.setHeader(name, value)`, for the answer that follows, whichever it is. */
export function headerSet(p: Printer, { name, value, at }: Of<'setHeader'>): string[] {
  p.here = at
  if (p.gives?.is === 'leaving') p.refuse(DUORYN.lateHeader())
  compared(p, name, value)
  const to = textOf(p, value, 'setHeader() of no text')
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  // The value first: when it is made of a cookie, it says so in what the call gets.
  const kept = p.fresh('header')
  return [
    `let ${kept} = ${to}`,
    `${p.answers()} = ${p.risky(`setHeader(${p.answers()}, ${text(name)}, ${kept})`)}`,
  ]
}

/**
 * Where the form reads the body of the request, with one that may do it more than once twice. `reads`: whether a function
 * that it gives the context to does so.
 */
export function bodyReads(
  form: unknown,
  reads: (path: string) => boolean = () => false,
  loop = false,
): number[] {
  if (typeof form !== 'object' || form === null) return []
  const [op, part, at, to] = ['op', 'part', 'at', 'to'].map((name) => Reflect.get(form, name))
  const again = (place: unknown): number[] => {
    const one = typeof place === 'number' ? place : 0
    return loop ? [one, one] : [one]
  }
  if (op === 'request' && part === 'body') return again(at)
  const own = isContextCall(form) && reads(String(to)) ? again(at) : []
  // Nobody counts how often a function inside of this one runs.
  const isInner = 'params' in form && 'body' in form
  const inner = loop || isInner || op === 'loop' || op === 'while' || op === 'each'
  const within = (of: unknown): number[] => bodyReads(of, reads, inner)
  if (op !== 'choice') return [...own, ...Object.values(form).flatMap(within)]
  // Only one side of a choice runs.
  const { then, otherwise, ...before }: { then?: unknown; otherwise?: unknown } = form
  const [one, other] = [within(then), within(otherwise)]
  return [...Object.values(before).flatMap(within), ...(one.length > other.length ? one : other)]
}

/**
 * Whether the form reads the session, reads or sets a cookie, or sets a header, which its answers have to know of. One that reads a cookie after it was set would get the new value, for which
 * the program has no place: such an endpoint has no form.
 */
export function changesAnswers(p: Printer, form: unknown): boolean {
  const read: { name: string; at: number; loop: boolean }[] = []
  const set: { name: string; at: number; loop: boolean; inside: Set<number> }[] = []
  let headers = false
  let session = false
  const walk = (of: unknown, loop: boolean): void => {
    if (typeof of !== 'object' || of === null) return
    const [op, name, at] = [Reflect.get(of, 'op'), Reflect.get(of, 'name'), Reflect.get(of, 'at')]
    if (op === 'setHeader') headers = true
    const known = typeof name === 'string' && typeof at === 'number'
    const part: unknown = op === 'request' ? Reflect.get(of, 'part') : undefined
    if (known && part === 'cookie') read.push({ name, at, loop })
    if (isSession(part) || op === 'setSession') session = true
    const before = read.length
    const inner = loop || op === 'loop' || op === 'while' || op === 'each'
    for (const child of Object.values(of)) walk(child, inner)
    if (known && op === 'setCookie')
      set.push({ name, at, loop, inside: new Set(read.slice(before).map((r) => r.at)) })
  }
  walk(form, false)
  for (const s of set)
    for (const r of read)
      if (r.name === s.name && ((r.loop && s.loop) || (r.at > s.at && !s.inside.has(r.at))))
        p.refuse(DUORYN.cookieAgain(s.name), r.at)
  return headers || session || read.length + set.length > 0
}

/** Statuses whose answers have no body, which `Response` refuses in JavaScript. */
const EMPTY = new Set([204, 205, 304])

const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** Whether an answer may have the status `code`. */
function mayHave({ as, value }: Pick<Of<'answer'>, 'as' | 'value'>, code: number): boolean {
  if (as === 'redirect') return REDIRECTS.has(code)
  return Number.isInteger(code) && code >= 200 && code <= 599 && !(value && EMPTY.has(code))
}

/** Whether `status` is one of some written numbers, which an answer may all have. */
const isSure = (answer: Of<'answer'>, status: Value): boolean =>
  status.op === 'choice'
    ? isSure(answer, status.then) && isSure(answer, status.otherwise)
    : status.op === 'number' && mayHave(answer, status.value)

/** The status that the code writes for an answer, or `undefined` for one that is worked out. */
export function statusOf(p: Printer, { as, status, value }: Of<'answer'>): number | undefined {
  if (status && status.op !== 'number') return undefined
  const written = status?.value ?? (as === 'redirect' ? REDIRECT_STATUS : 200)
  if (mayHave({ as, value }, written)) return written
  const call = as === 'text' ? 'new Response()' : `${as}()`
  return p.refuse(DUORYN.builtin(`${call} with this status`))
}

/** The same as code. One that is worked out and not allowed is an error in JavaScript, which it makes itself. */
function statusCode(p: Printer, answer: Of<'answer'>): string {
  const written = statusOf(p, answer)
  if (written !== undefined || !answer.status) return String(written)
  const { as, value } = answer
  const code = numeric(p, p.value(answer.status))
  if (isSure(answer, answer.status)) return `toInt(${code})`
  const allowed = as === 'redirect' ? [...REDIRECTS] : []
  const refused = as !== 'redirect' && value ? [...EMPTY] : []
  const list = (all: readonly number[]): string =>
    all.length ? `[${all.join(', ')}]` : 'emptyList<Int>()'
  return p.cut(p.js('js_status', code, list(allowed), list(refused)))
}

export function textOf(p: Printer, value: Value | undefined, what: string): string {
  const code = value && p.value(value)
  return code?.type.is === 'text' ? code.code : p.refuse(DUORYN.builtin(what))
}

/** What JSON does not bring back as it was, of what an action gives its page. */
function changedByJson(type: Type, seen = new Set<Type>()): string | undefined {
  if (seen.has(type)) return undefined
  seen.add(type)
  const inside = (types: Iterable<Type>): string | undefined => {
    for (const one of types) {
      const what = changedByJson(one, seen)
      if (what) return what
    }
    return undefined
  }
  switch (type.is) {
    case 'text':
    case 'number':
    case 'flag':
    case 'json':
    case 'mixed':
    case 'nothing':
      return undefined
    case 'maybe':
    case 'table':
      return inside([type.of])
    case 'list':
      return missing(type.of) === 'undefined' ? 'a list with `undefined`' : inside([type.of])
    case 'record':
      return inside(type.fields.values())
    default:
      return typeText(type)
  }
}

/**
 * The action of a page ends with `value`: an answer, or data for its page. Data leaves as an error (`SHOWN`), as the
 * main hands the request on with it.
 */
export function acted(p: Printer, value: Value | undefined): string[] {
  const shown = (data: string): string[] => {
    const all = data ? `${text(SHOWN)} + ${data}` : text(SHOWN)
    return [`return Err(${p.sent ? `thrownFor(${all}, ${p.sent})` : all})`]
  }
  if (!value || value.op === 'undefined') return shown('')
  if (value.op === 'choice') {
    const test = p.test(value.test)
    const [then, otherwise] = [value.then, value.otherwise].map((side) =>
      braces(p.scoped(() => acted(p, side))),
    )
    return [`if ${test} ${then} else ${otherwise}`]
  }
  const code = p.shown(value)
  const { type } = code
  if (type.is === 'answer' || type.is === 'received') {
    if (!own(code)) p.around.shares()
    const answer = p.fit(code, ANSWER)
    return [`return Ok(${p.sent ? `madeFor(${answer}, ${p.sent})` : answer})`]
  }
  if (type.is === 'nothing' && type.empty === 'undefined')
    return [...unread(code.code), ...shown('')]
  const what = changedByJson(type)
  if (what) p.refuse(DUORYN.builtin(`${what} in what an action gives its page`))
  const kept = (of: Code): string => {
    p.keeps = true
    const said = json(p, of).code
    p.keeps = false
    return said
  }
  if (missing(type) !== 'undefined') return shown(kept(code))
  const [all, one] = [p.fresh('all'), p.fresh('one')]
  const some = kept({ ...code, code: one, type: present(type) })
  return [`let ${all} = match ${code.code} { Some(${one}) { ${some} } None { "" } }`, ...shown(all)]
}

export function answered(p: Printer, value: Of<'answer'>): Code {
  const status = statusCode(p, value)
  const answer = (code: string): Code => ({ code, type: ANSWER, made: true, own: true })
  if (value.as === 'redirect') {
    const to = textOf(p, value.value, 'redirect() to something other than a text')
    return answer(p.risky(`redirected(${status}, ${to})`))
  }
  const body =
    value.as !== 'text' && value.value
      ? `${value.as}Answer(${status}, ${jsonBody(p, p.shown(value.value))})`
      : value.value
        ? `textAnswer(${status}, ${textOf(p, value.value, 'new Response() with something other than a text')})`
        : `emptyAnswer(${status})`
  if (!value.headers.length && !value.made) return answer(body)
  for (const { name, value: to } of value.headers) compared(p, name, to)
  const names = value.headers.map(({ name }) => text(name)).join(', ')
  const values = value.headers.map((h) => textOf(p, h.value, 'a header that is not a text'))
  const written = `withHeaders(${body}, [${names}], [${values.join(', ')}])`
  const own = value.headers.length ? p.risky(written) : body
  // Those that are put together take the place of what the answer has by itself.
  return answer(value.made ? headersGiven(p, own, value.made, [...NOT_HERE]) : own)
}
