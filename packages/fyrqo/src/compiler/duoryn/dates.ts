/** `Date`, which is its milliseconds in Duoryn. The server that starts the program says its zone. */

import { type DateMethod, isLocalDate, type LocalDateMethod, setsLocal } from '../targets/dates.ts'
import type { Value } from '../targets/form.ts'
import { DATE, NUMBER, TEXT, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { numeric, type Of, there } from './values.ts'

/** The place of each part in what `js_calendar` gives. */
const PARTS: Readonly<
  Record<Exclude<DateMethod, LocalDateMethod | 'getTime' | 'toISOString' | 'valueOf'>, number>
> = {
  getUTCFullYear: 0,
  getUTCMonth: 1,
  getUTCDate: 2,
  getUTCHours: 3,
  getUTCMinutes: 4,
  getUTCSeconds: 5,
  getUTCMilliseconds: 6,
  getUTCDay: 7,
}

/** The same in the zone of the server. */
const LOCAL: Readonly<Record<Exclude<LocalDateMethod, 'getTimezoneOffset'>, number>> = {
  getFullYear: 0,
  getMonth: 1,
  getDate: 2,
  getHours: 3,
  getMinutes: 4,
  getSeconds: 5,
  getMilliseconds: 6,
  getDay: 7,
}

const isDate = (code: Code): boolean => code.type.is === 'date'

/** `new Date(value)`, `Date.parse(text)` and `Date.UTC(year, month, …)`. */
export function dateOf(p: Printer, { way, args, at }: Of<'date'>): Code {
  if (way === 'UTC' || way === 'parts') {
    const codes = args.map((arg) => numeric(p, p.value(arg)))
    const rest = ['0.0', '0.0', '1.0', '0.0', '0.0', '0.0', '0.0'].slice(codes.length)
    const utc = p.js('js_date_utc', `[${[...codes, ...rest].join(', ')}]`)
    if (way === 'UTC') return { code: utc, type: NUMBER }
    return { code: p.cut(p.js('js_date_here', utc)), type: DATE }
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
  if (name === 'getTimezoneOffset')
    return { code: p.cut(p.js('js_zone_minutes', on.code)), type: NUMBER }
  if (isLocalDate(name)) {
    const here = p.cut(p.js('js_date_there', on.code))
    const part = p.js('js_date_part', here, String(LOCAL[name]))
    return { code: name === 'getMonth' ? `(${part} - 1.0)` : part, type: NUMBER }
  }
  const part = p.js('js_date_part', on.code, String(PARTS[name]))
  // January is 0.
  return { code: name === 'getUTCMonth' ? `(${part} - 1.0)` : part, type: NUMBER }
}

/** Where the first argument of a setter belongs in what `js_calendar` gives. Those behind it follow. */
const SETS: ReadonlyMap<string, number> = new Map(
  ['FullYear', 'Month', 'Date', 'Hours', 'Minutes', 'Seconds', 'Milliseconds'].map((part, i) => [
    part,
    i,
  ]),
)
/** The arguments go on to the day in a date, and to the milliseconds in a time. */
const lastOf = (first: number): number => (first < 3 ? 2 : 6)

/** What `date.setDate(day)` makes of the date. */
export function dateSet(p: Printer, { of, name, args, at }: Of<'dateSet'>): Code {
  const on = p.value(of)
  p.here = at
  const codes = args.map((arg) => numeric(p, p.value(arg)))
  const [only] = codes
  const wrong = (): never => p.refuse(DUORYN.builtin(`${name}() with these arguments`))
  if (!isDate(on) || !only) return wrong()
  if (name === 'setTime')
    return codes.length === 1 ? { code: p.js('js_date', only), type: DATE } : wrong()
  const first = SETS.get(name.replace(/^set(UTC)?/, ''))
  if (first === undefined || first + codes.length - 1 > lastOf(first)) return wrong()
  const isLocal = setsLocal(name)
  const from = isLocal ? p.cut(p.js('js_date_there', on.code)) : on.code
  const put = p.js('js_date_put', from, String(first), `[${codes.join(', ')}]`)
  return { code: isLocal ? p.cut(p.js('js_date_here', put)) : put, type: DATE }
}
