/** The `after` hooks of `src/hooks.ts` on their way to Duoryn: each gets the answer and gives the one that goes out. */

import type { Value } from '../targets/form.ts'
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

/** `response`, `response.status`, `response.ok` and `response.headers.get(name)` */
export function sentPart(
  p: Printer,
  part: 'response' | 'status' | 'ok' | 'sent',
  name: string,
): Code {
  switch (part) {
    case 'status':
      return wholeNumber(`${LEAVES}.response.status`)
    case 'ok':
      return {
        code: `(${LEAVES}.response.status >= 200 && ${LEAVES}.response.status < 300)`,
        type: FLAG,
      }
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
export function sentHeaderSet(p: Printer, { how, name, value, at }: Of<'sentHeader'>): string[] {
  p.here = at
  if (!value) return [`${LEAVES} = withoutHeader(${LEAVES}, ${text(name)})`]
  compared(p, name, value)
  const to = textOf(p, value, 'response.headers.set() of no text')
  const put = how === 'set' ? 'withHeader' : 'withMore'
  if (value.op === 'text' && isWritten(value))
    return [`${LEAVES} = ${put}(${LEAVES}, ${text(name)}, ${text(value.value.trim())}.asBytes())`]
  // A function behind `=>` can't set a variable around it.
  p.leaves++
  const kept = p.fresh('header')
  const bytes = p.risky(`headerBytes(${kept})`)
  return [`let ${kept} = ${to}`, `${LEAVES} = ${put}(${LEAVES}, ${text(name)}, ${bytes})`]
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
