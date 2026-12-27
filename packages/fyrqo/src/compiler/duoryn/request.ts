/** What an endpoint reads of its request, and what it answers. The names are those of `server/server.duo`. */

import { REDIRECT_STATUS } from '#config/defaults'
import { isCookieName } from '#config/http'
import type { Value } from '../targets/form.ts'
import { ANSWER, maybe, TEXT, type Type } from '../targets/types.ts'
import { json } from './json.ts'
import { text } from './names.ts'
import type { Code, Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'

/** The parameter of a compiled endpoint with its request. */
export const REQUEST = '_ctx'

const FROM = {
  param: 'askedParam',
  query: 'askedQuery',
  header: 'askedHeader',
  cookie: 'askedCookie',
} as const

export function requested(p: Printer, { part, name, at }: Of<'request'>): Code {
  if (part === 'path' || part === 'method') return { code: `${REQUEST}.${part}`, type: TEXT }
  if (part === 'cookie' && !isCookieName(name))
    return p.refuse(DUORYN.builtin(`cookies.get(${text(name)})`))
  const type: Type = maybe(TEXT, part === 'param' || part === 'cookie' ? 'undefined' : 'null')
  const given = part === 'param' ? `${REQUEST}, ` : ''
  const asked = `${FROM[part]}(${given}${text(name)})`
  const code: Code = { code: part === 'cookie' ? noted(p, asked) : asked, type }
  // Code may have tested a parameter before, but no call of `get()`.
  return part === 'param' ? p.narrowed(code, at, false) : code
}

/** The cookie that `asked` gives. An answer that is made after one was found is the visitor's own, which caches are told. */
function noted(p: Printer, asked: string): string {
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  p.risks++
  const found = p.fresh('found')
  return `(match ${asked} { Some(${found}) { ${p.sent} = true; Some(${found}) } None { None<Text>() } })`
}

/** Statuses whose answers have no body, which `Response` refuses in JavaScript. */
const EMPTY = new Set([204, 205, 304])

const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** The status that the code writes for an answer. One that is not a number there is not known to be allowed. */
function statusOf(p: Printer, { as, status, value }: Of<'answer'>): number {
  const code = status?.op === 'number' ? status.value : status ? 0 : undefined
  if (as === 'redirect') {
    if (REDIRECTS.has(code ?? REDIRECT_STATUS)) return code ?? REDIRECT_STATUS
    return p.refuse(DUORYN.builtin('redirect() with this status'))
  }
  const written = code ?? 200
  const mayBe = Number.isInteger(written) && written >= 200 && written <= 599
  if (mayBe && !(value && EMPTY.has(written))) return written
  return p.refuse(DUORYN.builtin(`${as === 'json' ? 'json()' : 'new Response()'} with this status`))
}

function textOf(p: Printer, value: Value | undefined, what: string): string {
  const code = value && p.value(value)
  return code?.type.is === 'text' ? code.code : p.refuse(DUORYN.builtin(what))
}

export function answered(p: Printer, value: Of<'answer'>): Code {
  const status = statusOf(p, value)
  const answer = (code: string): Code => ({ code, type: ANSWER, made: true, own: true })
  if (value.as === 'redirect') {
    const to = textOf(p, value.value, 'redirect() to something other than a text')
    return answer(p.risky(`redirected(${status}, ${to})`))
  }
  const body =
    value.as === 'json' && value.value
      ? `jsonAnswer(${status}, ${json(p, p.value(value.value)).code})`
      : value.value
        ? `textAnswer(${status}, ${textOf(p, value.value, 'new Response() with something other than a text')})`
        : `emptyAnswer(${status})`
  if (!value.headers.length) return answer(body)
  const names = value.headers.map(({ name }) => text(name)).join(', ')
  const values = value.headers.map((h) => textOf(p, h.value, 'a header that is not a text'))
  return answer(p.risky(`withHeaders(${body}, [${names}], [${values.join(', ')}])`))
}
