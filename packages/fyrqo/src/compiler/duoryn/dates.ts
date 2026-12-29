/** `Date`, which is its milliseconds in Duoryn. What depends on the zone of the server stays JavaScript. */

import type { DateMethod } from '../targets/dates.ts'
import type { Value } from '../targets/form.ts'
import { DATE, NUMBER, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { numeric, type Of, there } from './values.ts'

/** The place of each part in what `js_calendar` gives. */
const PARTS: Readonly<Record<Exclude<DateMethod, 'getTime' | 'toISOString' | 'valueOf'>, number>> =
  {
    getUTCFullYear: 0,
    getUTCMonth: 1,
    getUTCDate: 2,
    getUTCHours: 3,
    getUTCMinutes: 4,
    getUTCSeconds: 5,
    getUTCMilliseconds: 6,
    getUTCDay: 7,
  }

const isDate = (code: Code): boolean => code.type.is === 'date'

/** `new Date(value)`, `Date.parse(text)` and `Date.UTC(year, month, …)`. */
export function dateOf(p: Printer, { way, args, at }: Of<'date'>): Code {
  if (way === 'UTC') {
    const codes = args.map((arg) => numeric(p, p.value(arg)))
    const rest = ['0.0', '0.0', '1.0', '0.0', '0.0', '0.0', '0.0'].slice(codes.length)
    return { code: p.js('js_date_utc', `[${[...codes, ...rest].join(', ')}]`), type: NUMBER }
  }
  const [from] = args.map((arg: Value) => p.value(arg))
  p.here = at
  if (!from) return p.refuse(DUORYN.builtin('new Date()'))
  there(p, from)
  const type = way === 'parse' ? NUMBER : DATE
  if (from.type.is === 'text') return { code: p.cut(p.js('js_date_read', from.code)), type }
  if (isDate(from)) return { code: from.code, type }
  return { code: p.js('js_date', numeric(p, from)), type }
}

/** `date.getTime()` and the like. */
export function dateMethod(p: Printer, { of, name, at }: Of<'dateMethod'>): Code {
  const on = p.value(of)
  p.here = at
  there(p, on)
  if (!isDate(on)) {
    if (on.type.is === 'unclear') p.refuse(DUORYN.type(on.type.what))
    return p.refuse(DUORYN.type(`${typeText(on.type)} with \`${name}()\``))
  }
  if (name === 'getTime' || name === 'valueOf') return { code: on.code, type: NUMBER }
  if (name === 'toISOString') return { code: p.cut(p.js('js_date_text', on.code)), type: TEXT }
  const part = p.js('js_date_part', on.code, String(PARTS[name]))
  // January is 0.
  return { code: name === 'getUTCMonth' ? `(${part} - 1.0)` : part, type: NUMBER }
}
