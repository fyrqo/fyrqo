/** What an endpoint throws, as the text of an error in Duoryn (`errors.ts`). */

import type { Failure, Reason } from '../targets/form.ts'
import { type Empty, ERROR, missing, TEXT } from '../targets/types.ts'
import type { Code } from './code.ts'
import { ANSWER, AWAY, OWN_ERROR, PLAIN } from './errors.ts'
import { jsonOfItem } from './json.ts'
import { text } from './names.ts'
import type { Printer } from './print.ts'
import { statusOf, textOf } from './request.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of } from './values.ts'

/** The text of what is thrown, for `p.thrown()`. */
export function failure(p: Printer, error: Failure): string {
  switch (error.is) {
    case 'error':
      return `(${text(PLAIN)} + ${reason(p, error.text)})`
    case 'own':
      return `(${text(`${OWN_ERROR}${error.label}|${error.marks.join('|')}|\n`)} + ${p.value(error.text).code})`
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
      return again.type.is === 'error' ? again.code : p.refuse(DUORYN.thrown())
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
    case 'call':
      return failure(p, { is: 'value', value: error.call })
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

/** `new NotFound(id)` or `error(404)` in a variable, as an argument, or given by a function. */
export const madeError = (p: Printer, error: Failure): Code =>
  error.is === 'redirect' ? p.refuse(DUORYN.errorValue()) : { code: failure(p, error), type: ERROR }

/** `caught instanceof NotFound` */
export function isOwn(p: Printer, { value, mark }: Of<'isOwn'>): Code {
  const { type, code } = p.value(value)
  if (type.is !== 'error') return p.refuse(DUORYN.errorValue())
  // `HttpError`, which `error()` throws.
  const is = mark ? p.js('js_is_own', code, text(mark)) : `${code}.startsWith(${text(ANSWER)})`
  return { code: is, type: { is: 'flag' } }
}

/** The fields and the message of an error (`OWN_ERROR`). Those of the class are behind those of the one above it. */
export function carries(p: Printer, { names, values, first, above }: Of<'carries'>): Code {
  const fields = names.map((name, i) => {
    const value = values[i]
    const code = value && p.value(value)
    if (!code || missing(code.type) === 'either') return p.refuse(DUORYN.thrown())
    const written = (of: Code): string =>
      `${text(`${JSON.stringify(name)}:`)} + ${jsonOfItem(p, of)} + ","`
    // A field that is `undefined` is not there.
    return missing(code.type) === 'undefined'
      ? p.match(code, (of) => `(${written(of)})`, '""')
      : written(code)
  })
  const own = fields.length ? `(${fields.join(' + ')})` : text('')
  if (above && first) return { code: p.js('js_error_with', p.value(first).code, own), type: TEXT }
  return {
    code: `(${own} + ${text('\n')} + ${reason(p, { value: first, sure: false, or: '' })})`,
    type: TEXT,
  }
}

/** `caught.message`, `caught.name`, and the fields that the class of the error has. */
export function errorPart(p: Printer, code: string, name: string, at: number): Code {
  if (name === 'message') return { code: p.js('js_message', code), type: TEXT }
  if (name === 'name') return { code: p.js('js_error_name', code), type: TEXT }
  // TypeScript lets code read one only behind a test of the class.
  const type = p.around.types.at(at)
  const empty = type && missing(type)
  if (!type || /^(unclear|never)$/.test(type.is) || empty === 'either' || !p.around.outside)
    return p.refuse(DUORYN.errorValue())
  if (empty === 'undefined' && type.is === 'maybe') {
    const [own, read] = [p.fresh('own'), p.around.outside.reader(type.of, at)]
    const some = `Some(${p.cut(`${read}(${own})`)})`
    const lines = [`let ${own} = ${p.js('js_own_field', code, text(name))}`]
    return {
      code: p.block(lines, `(if ${own} == "" { ${p.none(type.of)} } else { ${some} })`),
      type,
    }
  }
  const read = p.around.outside.reader(type, at)
  return { code: p.cut(`${read}(${p.js('js_own_field', code, text(name))})`), type }
}
