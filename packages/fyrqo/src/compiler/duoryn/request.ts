/** What an endpoint reads of its request, and what it answers. The names are those of `server/server.duo`. */

import { maybe, TEXT, type Type } from '../targets/types.ts'
import { json } from './json.ts'
import { text } from './names.ts'
import type { Code, Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'

/** The parameter of a compiled endpoint with its request. */
export const REQUEST = '_ctx'

const FROM = { param: 'askedParam', query: 'askedQuery', header: 'askedHeader' } as const

export function requested(p: Printer, { part, name, at }: Of<'request'>): Code {
  if (part === 'path' || part === 'method') return { code: `${REQUEST}.${part}`, type: TEXT }
  const type: Type = maybe(TEXT, part === 'param' ? 'undefined' : 'null')
  const given = part === 'param' ? `${REQUEST}, ` : ''
  const code: Code = { code: `${FROM[part]}(${given}${text(name)})`, type }
  // Code may have tested a parameter before, but no call of `get()`.
  return part === 'param' ? p.narrowed(code, at, false) : code
}

/** Statuses whose answers have no body, which `Response` refuses in JavaScript. */
const EMPTY = new Set([204, 205, 304])

export function answered(p: Printer, { value, status }: Of<'answer'>): Code {
  const code = status?.op === 'number' ? status.value : status ? 0 : 200
  if (!Number.isInteger(code) || code < 200 || code > 599 || EMPTY.has(code))
    return p.refuse(DUORYN.builtin('json() with this status'))
  const body = json(p, p.value(value))
  return {
    code: `jsonAnswer(${code}, ${body.code})`,
    type: { is: 'answer' },
    made: true,
    own: true,
  }
}
