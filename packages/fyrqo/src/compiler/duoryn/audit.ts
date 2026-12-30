/** `ctx.audit(event, details)`: one line of JSON in the log, as the JavaScript writes it. */

import { held } from '../targets/form.ts'
import { maybe, nothing, present, TEXT, type Type } from '../targets/types.ts'
import type { Audit } from '../targets/web.ts'
import { type Code, NOTHING } from './code.ts'
import { perhaps } from './hooks.ts'
import { json } from './json.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { REQUEST, textOf } from './request.ts'
import { DUORYN } from './rules.ts'

/** What only the JavaScript knows of an event: the app's own `audit`, or the trace that it belongs to. */
const ELSEWHERE =
  '`ctx.audit()` in an app with `audit` in its `src/hooks.ts`, or with `telemetry()`,'

const isId = ({ is }: Type): boolean => is === 'text' || is === 'number' || is === 'mixed'

/** Who it was: `ctx.locals.user`, or its `id`. */
function userOf(p: Printer, at: number): Code {
  const nobody: Code = { code: 'None<Text>()', type: maybe(TEXT, 'null') }
  if (!p.around.locals?.fields.has('user')) return nobody
  const user = perhaps(p, { op: 'request', part: 'local', name: 'user', at })
  const type = present(user.type)
  const id = type.is === 'record' ? type.fields.get('id') : type
  if (!id) return nobody
  if (!isId(present(id)))
    return p.refuse(DUORYN.builtin('`ctx.audit()` with this `ctx.locals.user`'))
  const one = p.fresh('one')
  const inner = type.is === 'record' ? `${one}.${fieldName('id')}` : one
  const there = present(id) === id ? `Some(${inner})` : inner
  const none = p.none(present(id))
  const code = `(match ${user.code} { Some(${one}) { ${there} } None { ${none} } })`
  return { code, type: maybe(present(id), 'null') }
}

export function audited(p: Printer, { event, details, at }: Audit): Code {
  p.here = at
  if (!p.around.outside || !p.gives) p.refuse(DUORYN.builtin('ctx.audit() here'))
  if (!p.around.audits) p.refuse(DUORYN.builtin(ELSEWHERE))
  const value = (name: string, code: Code) => {
    const own = p.fresh(name)
    p.hold(own, code)
    return { name, value: held(own) }
  }
  const visitor = p.fresh('visitor')
  const clock = { op: 'builtin', name: 'Date.now', args: [], known: 'number', at } as const
  const now = { op: 'date', way: 'new', args: [clock], at } as const
  const fields = [
    value('event', { code: textOf(p, event, 'ctx.audit() of no text'), type: TEXT }),
    { name: 'at', value: { op: 'dateMethod', of: now, name: 'toISOString', at } as const },
    value('requestId', { code: `${REQUEST}.id`, type: TEXT }),
    value('ip', { code: visitor, type: maybe(TEXT, 'null') }),
    value('user', userOf(p, at)),
    { name: 'details', value: details ?? ({ op: 'record', parts: [{ fields: [] }], at } as const) },
  ]
  const line = json(p, p.shown({ op: 'record', parts: [{ fields }], at })).code
  const before = [
    `let ${visitor}_ = visitor(TRUST)`,
    `let ${visitor} = if ${visitor}_ == "" { None<Text>() } else { Some(${visitor}_) }`,
    `says(false, ${text('{"audit":')} + ${line} + "}")`,
  ]
  return { code: p.block(before, NOTHING), type: nothing('undefined') }
}
