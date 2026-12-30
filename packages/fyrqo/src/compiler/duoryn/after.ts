/** The `after` hooks of `src/hooks.ts` on their way to Duoryn: each gets the answer and gives the one that goes out. */

import { ANSWER_INIT, NOT_HERE } from '../rust/request.ts'
import type { Step, Value } from '../targets/form.ts'
import { FLAG, maybe, TEXT } from '../targets/types.ts'
import type { Code } from './code.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { compared, textOf } from './request.ts'
import { DUORYN } from './rules.ts'
import { braces } from './steps.ts'
import type { Of } from './values.ts'
import { wholeNumber } from './whole.ts'

/** The variable of a compiled hook with the answer. */
export const LEAVES = '_answer'

/** `answer.status` and `answer.ok` of the answer in the variable `on`. */
export function answerPart(on: string, part: 'status' | 'ok'): Code {
  const status = `${on}.response.status`
  if (part === 'status') return wholeNumber(status)
  return { code: `(${status} >= 200 && ${status} < 300)`, type: FLAG }
}

/** `response`, `response.status`, `response.ok` and `response.headers.get(name)` */
export function sentPart(
  p: Printer,
  part: 'response' | 'status' | 'ok' | 'sent',
  name: string,
): Code {
  switch (part) {
    case 'status':
    case 'ok':
      return answerPart(LEAVES, part)
    case 'sent':
      return { code: `sentHeader(${LEAVES}, ${text(name)})`, type: maybe(TEXT, 'null') }
    case 'response':
      return p.refuse(DUORYN.hookResult())
  }
}

/** Whether the `after` hook `form` reads a cookie or a header by name, takes a header away or gives another answer. */
export const looksAt = (form: unknown): boolean => {
  if (typeof form !== 'object' || form === null) return false
  const [op, part] = [Reflect.get(form, 'op'), Reflect.get(form, 'part')]
  return (
    op === 'answer' ||
    op === 'paged' ||
    (op === 'request' && (part === 'sent' || part === 'cookie')) ||
    (op === 'sentHeader' && Reflect.get(form, 'value') === undefined) ||
    Object.values(form).some(looksAt)
  )
}

/** Whether the value of a header is written out, and has only what any header may have. */
export const isWritten = (value: object | null | undefined): boolean =>
  !value ||
  (Reflect.get(value, 'op') === 'text' &&
    /^[\x20-\x7e]*$/.test(String(Reflect.get(value, 'value'))))

/** `response.headers.set(name, value)`, `.append(name, value)` and `.delete(name)` */
export const sentHeaderSet = (p: Printer, value: Of<'sentHeader'>): string[] =>
  headerChanged(p, LEAVES, value)

/** `answer.headers.set(name, value)` of an answer that the code has made, and `append()` and `delete()` */
export function answerChange(
  p: Printer,
  on: string,
  { way, key, value, at }: Extract<Step, { op: 'enter' }>,
): string[] {
  const how = way === 'set' || way === 'append' || way === 'delete' ? way : undefined
  const name = key?.op === 'text' ? key.value.toLowerCase() : ''
  if (!how || (how !== 'delete' && !value)) return p.refuse(DUORYN.method(way), at)
  if (NOT_HERE.has(name) || !/^[\w-]+$/.test(name)) return p.refuse(ANSWER_INIT(), at)
  return headerChanged(p, on, { how, name, value: how === 'delete' ? undefined : value, at })
}

/** Sets, extends or takes away a header of the answer in the variable `on`. */
function headerChanged(
  p: Printer,
  on: string,
  { how, name, value, at }: Pick<Of<'sentHeader'>, 'how' | 'name' | 'value' | 'at'>,
): string[] {
  p.here = at
  if (!value) return [`${on} = withoutHeader(${on}, ${text(name)})`]
  compared(p, name, value)
  const to = textOf(p, value, 'response.headers.set() of no text')
  const put = how === 'set' ? 'withHeader' : 'withMore'
  if (value.op === 'text' && isWritten(value))
    return [`${on} = ${put}(${on}, ${text(name)}, ${text(value.value.trim())}.asBytes())`]
  // A function behind `=>` can't set a variable around it.
  if (on === LEAVES) p.leaves++
  const kept = p.fresh('header')
  const bytes = p.risky(`headerBytes(${kept})`)
  return [`let ${kept} = ${to}`, `${on} = ${put}(${on}, ${text(name)}, ${bytes})`]
}

/** The hook ends with `value`: another answer, the one that it got, or nothing. */
export function leaving(p: Printer, value: Value | undefined): string[] {
  const out = (answer: string): string[] => {
    const given = p.sent ? `madeFor(${answer}, ${p.sent})` : answer
    return [`return ${p.throws ? `Ok(${given})` : given}`]
  }
  switch (value?.op) {
    case undefined:
    case 'undefined':
      return out(LEAVES)
    case 'answer':
      return out(`inPlaceOf(${LEAVES}, ${p.value(value).code})`)
    case 'choice': {
      const [then, otherwise] = [value.then, value.otherwise].map((side) =>
        braces(p.scoped(() => leaving(p, side))),
      )
      return [`if ${p.test(value.test)} ${then} else ${otherwise}`]
    }
    default:
      if (value?.op === 'request' && value.part === 'response') return out(LEAVES)
      return p.refuse(DUORYN.hookResult(), value && 'at' in value ? value.at : undefined)
  }
}
