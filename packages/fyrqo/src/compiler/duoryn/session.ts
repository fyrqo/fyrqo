/**
 * `ctx.session` in a server in Duoryn: `server/session.duo` opens the visitor's cookie. What changes the session goes with the
 * headers that the code sets, and the cookie is written once the answer is there.
 */

import type { Questions } from '../targets/checker.ts'
import type { RequestPart } from '../targets/form.ts'
import { FLAG, join, maybe, NUMBER, nothing, TEXT, type Type } from '../targets/types.ts'
import { audited } from './audit.ts'
import type { Code, Outside } from './code.ts'
import { json } from './json.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import type { Of } from './values.ts'

/** A file that no app has, in which TypeScript is asked what the app says of its sessions. */
export const SESSION_PROBE = '.fyrqo/session-data.ts'
export const SESSION_QUESTION: Questions = {
  source:
    "data\nimport type { SessionData } from 'fyrqo/router'\ndeclare const data: SessionData\n",
  names: [0],
  functions: [],
}

const PARTS = ['session', 'sessionHas', 'sessionNew', 'sessionId', 'sessionAge'] as const

type SessionPart = (typeof PARTS)[number]

export const isSession = (part: unknown): part is SessionPart & RequestPart =>
  PARTS.some((one) => one === part)

/** Whether reading `part` may end with an error: the value may be another one than the app says. */
export const mayMiss = (part: unknown): boolean => part === 'session' || part === 'sessionId'

/** What functions get of the request. After the code has changed the session, it is the changed one. */
export const asAsked = (p: Printer): string =>
  p.session ? `sessionNow(_ctx, ${p.answers()})` : '_ctx'

/** What the code reads of the session. An answer that is made after one was read is the visitor's own when they have one. */
export function ofSession(p: Printer, part: SessionPart, name: string, at: number): Code {
  p.here = at
  const { session, outside } = p.around
  if (!session || !outside) return p.refuse(DUORYN.session(), at)
  // Each object has these without anybody who has set them.
  if (part === 'session' && name in {})
    return p.refuse(DUORYN.builtin(`session.get(${text(name)})`), at)
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  const read = (code: string): string =>
    p.block([`if _ctx.visit.known { ${p.answers()}.own = true }`], code)
  const asked = asAsked(p)
  switch (part) {
    case 'sessionNew':
      return { code: read('!_ctx.visit.known'), type: FLAG }
    case 'sessionHas':
      return { code: read(`${asked}.visit.names.contains(${text(name)})`), type: FLAG }
    case 'sessionAge':
      return { code: read(`visitAge(${asked})`), type: maybe(NUMBER, 'undefined') }
    case 'sessionId':
      // The JavaScript draws one for a visitor without a session.
      return { code: read(p.risky(`${pick(p, outside, TEXT, at)}(visitId(${asked}))`)), type: TEXT }
    case 'session': {
      const type = typeOf(p, session, name, at)
      const value = `${pick(p, outside, type, at)}(visitValue(${asked}, ${text(name)}))`
      return { code: read(p.risky(value)), type, made: true, own: false }
    }
  }
}

/** `ctx.session.set(…)` and what else changes the session, which the cookie of the answer says. */
export function sessionSet(p: Printer, { way, name, value, at }: Of<'setSession'>): string[] {
  p.here = at
  if (!p.around.session || !p.around.outside) return p.refuse(DUORYN.session(), at)
  if (p.gives?.is === 'leaving') p.refuse(DUORYN.lateSession(), at)
  const lines: string[] = []
  // The value first: what it reads of the session is what there is before.
  const kept = p.fresh('kept')
  if (value) lines.push(`let ${kept} = ${json(p, p.shown(value)).code}`)
  if (way === 'regenerate' || way === 'destroy') {
    const event = { op: 'text', value: `session.${way}${way === 'destroy' ? 'ed' : 'd'}` } as const
    lines.push(`let _ = ${audited(p, { op: 'audit', event, details: undefined, at }).code}`)
  }
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  const said = [text(way), text(name), value ? kept : '"null"'].join(', ')
  // Who uses the session gets an answer of their own, also when nothing changes in the end.
  const own = `if _ctx.visit.known { ${p.answers()}.own = true }`
  return [...lines, own, `${p.answers()} = sessionChanged(${p.answers()}, ${said})`]
}

/** The function that takes a value of the session, which the JavaScript has to do when it is of another type. */
function pick(p: Printer, outside: Outside, type: Type, at: number): string {
  if (outside.late(at)) p.refuse(DUORYN.askedAgain(), at)
  // The JavaScript would do the work of the route once more.
  if (p.gives?.is === 'leaving') p.refuse(DUORYN.cutAgain(), at)
  return outside.picker(type, at)
}

/** What `session.get(name)` gives, by what the app says of its sessions. */
function typeOf(p: Printer, session: Type, name: string, at: number): Type {
  const type = session.is === 'record' ? session.fields.get(name) : undefined
  const both = type && type.is !== 'unclear' ? join(type, nothing('undefined')) : undefined
  return both ?? p.refuse(DUORYN.sessionType(name), at)
}
