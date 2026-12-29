/** What `Intl` writes, in Duoryn: with the shapes that the build has read from the JavaScript engine. */

import type {
  DateShape,
  NamesShape,
  NumberShape,
  NumberStep,
  NumberStyle,
  Places,
} from '../targets/formats.ts'
import { DATE, NUMBER, TEXT, type Type, typeText } from '../targets/types.ts'
import type { Code } from './code.ts'
import { listText, text } from './names.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { numeric, type Of, there } from './values.ts'

const LARGEST = 100

/** A number of digits: one that is written down as it is, and another once it is sure that it can be one. */
function places(p: Printer, { value, usual }: Places): string {
  if (!value) return String(usual)
  if (value.op !== 'number') return p.cut(p.js('js_places', numeric(p, p.value(value))))
  if (!Number.isInteger(value.value) || value.value < 0 || value.value > LARGEST)
    return p.refuse(DUORYN.builtin('a number of digits that JavaScript refuses'))
  return String(value.value)
}

function digits(p: Printer, { least, most }: NumberStyle): readonly [string, string] {
  const [from, to] = [places(p, least), places(p, most)]
  if (!least.value && !most.value) return [from, to]
  // The one that nobody asks for goes with the other.
  if (!least.value && !least.written) return [`min(${from}, ${to})`, to]
  if (!most.value && !most.written) return [from, `max(${from}, ${to})`]
  return [from, p.cut(p.js('js_most', from, to))]
}

const step = ({ drop, before, after, below, behind }: NumberStep): string =>
  `JsNumberStep { drop: ${drop}, before: ${text(before)}, after: ${text(after)}, below: ${text(below)}, behind: ${text(behind)} }`

function numberForm(p: Printer, shape: NumberShape): string {
  const { point, comma, group, last, from, shift, whole, free, none, endless, under } = shape
  const fields = [
    `point: ${text(point)}, comma: ${text(comma)}, group: ${group}, last: ${last}, from: ${from}`,
    `digits: ${listText(shape.digits)}, shift: ${shift}, whole: ${whole}, free: ${free}`,
    `none: ${text(none)}, endless: ${text(endless)}, under: ${text(under)}`,
    `steps: [${shape.steps.map(step).join(', ')}]`,
  ]
  return p.around.table('JsNumberForm', `JsNumberForm { ${fields.join(', ')} }`)
}

function dateForm(p: Printer, { pieces, tail, digits, shift, since }: DateShape): string {
  const all = pieces.map(
    ({ before, part, names }) =>
      `JsDatePiece { before: ${text(before)}, part: ${part}, names: ${listText(names)} }`,
  )
  const fields = [
    `pieces: [${all.join(', ')}], tail: ${text(tail)}, digits: ${listText(digits)}`,
    `shift: ${shift}, since: ${since}`,
  ]
  return p.around.table('JsDateForm', `JsDateForm { ${fields.join(', ')} }`)
}

function numberIn(p: Printer, on: Code, style: NumberStyle): Code {
  const [form, places] = [numberForm(p, style.shape), digits(p, style)]
  const written = (helper: 'js_format_big' | 'js_format_number', code: string): string =>
    p.js(helper, form, code, ...places)
  if (on.type.is === 'number') return { code: written('js_format_number', on.code), type: TEXT }
  if (on.type.is === 'big')
    return { code: written('js_format_big', `${on.code}.decimalText()`), type: TEXT }
  const [n, big] = [p.fresh('n'), p.fresh('big')]
  const cases = `MixedNumber(${n}) { ${written('js_format_number', n)} } MixedBig(${big}) { ${written('js_format_big', big)} }`
  return { code: `(match ${on.code} { ${cases} else { "" } })`, type: TEXT }
}

/** `number | bigint` */
const isEither = (type: Type): boolean =>
  type.is === 'mixed' && type.kinds.every((kind) => kind === 'number' || kind === 'big')

const dateIn = (p: Printer, on: Code, shape: DateShape): Code => ({
  code: p.cut(p.js('js_format_date', dateForm(p, shape), on.code)),
  type: TEXT,
})

function nameIn(p: Printer, on: Code, { letters, names }: NamesShape): Code {
  const all = [...names].map(([code, name]) => `\n${code}${name}`).join('')
  const table = p.around.table('Text', text(`${all}\n`))
  return { code: p.cut(p.js('js_format_name', table, String(letters), on.code)), type: TEXT }
}

/** `value.toLocaleString('en', { … })` */
export function localText(p: Printer, { of, number: style, date, at }: Of<'localText'>): Code {
  const on = there(p, p.value(of))
  p.here = at
  const { is } = on.type
  if (style && (is === 'number' || is === 'big' || isEither(on.type))) return numberIn(p, on, style)
  if (date && is === 'date') return dateIn(p, on, date)
  return p.refuse(DUORYN.type(`${typeText(on.type)} with \`toLocaleString()\``))
}

/** `new Intl.NumberFormat('en', { … }).format(value)` */
export function formatted(p: Printer, { of, format, at }: Of<'formatted'>): Code {
  const on = there(p, p.value(of))
  p.here = at
  const { is } = on.type
  if (format.is === 'number' && (is === 'number' || is === 'big' || isEither(on.type)))
    return numberIn(p, on, format.style)
  if (format.is === 'names' && is === 'text') return nameIn(p, on, format.shape)
  if (format.is === 'date' && is === 'date') return dateIn(p, on, format.shape)
  // A number is a time, whose parts of a millisecond a date does not have.
  if (format.is === 'date' && is === 'number')
    return dateIn(p, { code: p.js('js_date', p.fit(on, NUMBER)), type: DATE }, format.shape)
  return p.refuse(DUORYN.type(`${typeText(on.type)} in an \`Intl\` format`))
}
