/**
 * Functions of the app that take the context of a request: `const user = await currentUser(ctx)`. Each is one of the
 * program that gets the request, and what it says of the answer goes back to the caller with what it gives: the headers
 * that it sets, and that the answer is the visitor's own once a cookie was read.
 */

import type { Code } from './code.ts'
import { CALLS } from './deeds.ts'
import { LOCALS } from './hooks.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { asAsked, isSession } from './session.ts'

/** What functions with the context read and say of an answer. */
export interface Said {
  /** The names of the cookies. */
  readonly read: ReadonlySet<string>
  readonly set: ReadonlySet<string>
  /** They set a header, or read or change the session. */
  readonly more: boolean
  /** What they do with the session. */
  readonly session: { readonly read: boolean; readonly changed: boolean }
}

/** The same of `form` alone, without the functions that it calls. */
export function saidIn(form: unknown): Said {
  const [read, set] = [new Set<string>(), new Set<string>()]
  let more = false
  const session = { read: false, changed: false }
  const walk = (of: unknown): void => {
    if (typeof of !== 'object' || of === null) return
    const op: unknown = Reflect.get(of, 'op')
    const part: unknown = op === 'request' ? Reflect.get(of, 'part') : undefined
    if (isSession(part)) session.read = true
    if (op === 'setSession') session.changed = true
    if (op === 'setHeader' || isSession(part) || op === 'setSession') more = true
    if (part === 'cookie') read.add(String(Reflect.get(of, 'name')))
    if (op === 'setCookie') set.add(String(Reflect.get(of, 'name')))
    for (const child of Object.values(of)) walk(child)
  }
  walk(form)
  return { read, set, more, session }
}

/** Whether `form` calls a function that it gives the context to. */
export const isContextCall = (form: object): boolean =>
  CALLS.has(Reflect.get(form, 'op')) && Reflect.get(form, 'context') === true

/** The functions with the context that `form` calls. */
export function contextCalls(form: unknown, out = new Set<string>()): ReadonlySet<string> {
  if (typeof form !== 'object' || form === null) return out
  if (isContextCall(form)) out.add(String(Reflect.get(form, 'to')))
  for (const part of Object.values(form)) contextCalls(part, out)
  return out
}

export const joinedSaid = (all: readonly Said[]): Said => ({
  read: new Set(all.flatMap(({ read }) => [...read])),
  set: new Set(all.flatMap(({ set }) => [...set])),
  more: all.some(({ more }) => more),
  session: {
    read: all.some(({ session }) => session.read),
    changed: all.some(({ session }) => session.changed),
  },
})

export const saysSome = ({ read, set, more }: Said): boolean => more || read.size + set.size > 0

/**
 * Whether the functions that `form` gives the context to say something of the answer. A cookie that one function sets and
 * another one reads would have the new value there, for which the program has no place.
 */
export function saidByCalls(p: Printer, form: unknown): boolean {
  const others = joinedSaid([...contextCalls(form)].map((path) => p.around.says(path)))
  const own = saidIn(form)
  const again =
    [...others.set].find((name) => own.read.has(name) || others.read.has(name)) ??
    [...own.set].find((name) => others.read.has(name))
  if (again !== undefined) p.refuse(DUORYN.cookieAgain(again))
  p.session = own.session.changed || others.session.changed
  return saysSome(others)
}

/** What a function gets before its own arguments. */
export function contextGiven(p: Printer): string[] {
  // The JavaScript could not do the work of the route again.
  if (p.gives?.is === 'leaving')
    p.refuse(DUORYN.builtin('`ctx` given to a function by an `after` hook'))
  return [asAsked(p), ...(p.around.locals ? [LOCALS] : [])]
}

/** What `code` gives, the call of a function that says something of the answer besides (`Told`). */
export function told(p: Printer, code: string, throws: boolean): Pick<Code, 'code'> {
  const sent = p.answers()
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  const all = p.fresh('told')
  const adds = `${sent} = givenAfter(${sent}, ${all}.given)`
  if (!throws) return { code: p.block([`let ${all} = ${code}`, adds], `${all}.value`) }
  const [reason, lost] = [p.fresh('reason'), p.fresh('lost')]
  const thrown = [
    `let ${lost} = thrownWith(${reason})`,
    `${sent} = givenAfter(${sent}, ${lost}.given)`,
    ...p.thrown(`${lost}.reason`),
  ]
  return {
    code: `(match ${code} { Ok(${all}) { ${adds}; ${all}.value } Err(${reason}) { ${thrown.join('; ')} } })`,
  }
}
