/** What of a function may end with an error, which its callers have to know. */

import { isWritten } from './after.ts'
import { CALLS } from './deeds.ts'
import { mayMiss } from './session.ts'

/** What may let an error out of the form: its own `throw`s, and the functions that it calls. */
export function risksOf(
  form: unknown,
  out = { throws: false, calls: new Set<string>() },
): typeof out {
  if (typeof form !== 'object' || form === null) return out
  const op = 'op' in form ? form.op : undefined
  // A header or an address can hold a character that no answer may have.
  const outside = op === 'fetch' || op === 'received' || op === 'bound'
  const checked = op === 'answer' && ('as' in form ? form.as === 'redirect' : false)
  const headers =
    op === 'answer' && 'headers' in form && Array.isArray(form.headers) ? form.headers : []
  if (
    outside ||
    op === 'throw' ||
    op === 'apply' ||
    (op === 'request' && mayMiss(Reflect.get(form, 'part'))) ||
    (op === 'matching' && !isWritten(Reflect.get(form, 'by'))) ||
    op === 'setCookie' ||
    op === 'setSession' ||
    op === 'setHeader' ||
    op === 'paged' ||
    (op === 'sentHeader' && !isWritten(Reflect.get(form, 'value'))) ||
    (op === 'enter' && 'answers' in form && !isWritten(Reflect.get(form, 'value'))) ||
    checked ||
    headers.length ||
    (op === 'answer' && Reflect.get(form, 'made') !== undefined)
  )
    out.throws = true
  if (CALLS.has(op) && 'to' in form) out.calls.add(String(form.to))
  // An error in a `try` goes no further than its `catch`.
  const parts =
    op === 'try' && 'caught' in form && form.caught ? [form.caught] : Object.values(form)
  for (const part of parts) risksOf(part, out)
  return out
}
