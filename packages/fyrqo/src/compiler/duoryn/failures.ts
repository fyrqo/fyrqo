/** What an endpoint throws, as the text of an error in Duoryn (`errors.ts`). */

import type { Failure, Reason } from '../targets/form.ts'
import { type Empty, missing } from '../targets/types.ts'
import { ANSWER, AWAY, PLAIN } from './errors.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { statusOf, textOf } from './request.ts'
import { DUORYN } from './rules.ts'
import { asText } from './values.ts'

/** The text of what is thrown, for `p.thrown()`. */
export function failure(p: Printer, error: Failure): string {
  switch (error.is) {
    case 'error':
      return `(${text(PLAIN)} + ${reason(p, error.text)})`
    case 'missing':
      return `(${text(`${ANSWER}404 `)} + ${reason(p, error.text)})`
    case 'answer': {
      const { status: written } = error
      if (written?.op === 'number')
        return `(${text(`${ANSWER}${written.value} `)} + ${reason(p, error.text)})`
      const status = error.status && p.value(error.status)
      if (status?.type.is !== 'number') return p.refuse(DUORYN.thrown())
      return `(${text(ANSWER)} + ${asText(p, status)} + " " + ${reason(p, error.text)})`
    }
    case 'value': {
      const again = p.value(error.value)
      return again.error ? again.code : p.refuse(DUORYN.thrown())
    }
    case 'redirect': {
      // What catches it would get an answer, which is no value here.
      if (!p.around.outside || p.tries) return p.refuse(DUORYN.thrown())
      const { to, status } = error
      const code = statusOf(p, {
        op: 'answer',
        as: 'redirect',
        value: to,
        status,
        headers: [],
        at: p.here,
      })
      if (code === undefined) return p.refuse(DUORYN.builtin('redirect() with this status'))
      return `(${text(`${AWAY}${code} `)} + ${textOf(p, to, 'redirect() to something other than a text')})`
    }
    default:
      return p.refuse(DUORYN.thrown())
  }
}

function reason(p: Printer, { value, or }: Reason): string {
  if (!value) return text(or)
  const code = p.value(value)
  const empty: Empty | undefined = missing(code.type)
  if (!empty || empty === 'null') return asText(p, code)
  if (code.type.is === 'maybe') return p.which(code, (some) => asText(p, some), text(or))
  if (empty === 'either') p.refuse(DUORYN.whichMissing())
  return p.after(code.code, text(or))
}
