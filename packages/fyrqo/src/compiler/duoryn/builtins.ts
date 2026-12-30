/** Functions that JavaScript has itself: `Math.max()`, `Number()`, `JSON.stringify()`. */
import type { Builtin } from '../targets/builtins.ts'
import type { Value } from '../targets/form.ts'
import { missing, NUMBER, TEXT, type Type, typeText } from '../targets/types.ts'
import { sure } from './claimed.ts'
import type { Code } from './code.ts'
import type { HelperName } from './helpers.ts'
import { iterated } from './items.ts'
import { entries, hasName, json, keysOf, valuesOf } from './json.ts'
import { number } from './names.ts'
import { parsedJson } from './outside.ts'
import type { Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { power } from './sums.ts'
import { fromEntries } from './tables.ts'
import { asText, eitherWay, flag, numeric, type Of, shownText, there, truth } from './values.ts'
import { wholeNumber } from './whole.ts'

const NUMBERS: Partial<Record<Builtin, number>> = {
  'Math.E': Math.E,
  'Math.LN10': Math.LN10,
  'Math.LN2': Math.LN2,
  'Math.LOG10E': Math.LOG10E,
  'Math.LOG2E': Math.LOG2E,
  'Math.PI': Math.PI,
  'Math.SQRT1_2': Math.SQRT1_2,
  'Math.SQRT2': Math.SQRT2,
  'Number.EPSILON': Number.EPSILON,
  'Number.MAX_SAFE_INTEGER': Number.MAX_SAFE_INTEGER,
  'Number.MAX_VALUE': Number.MAX_VALUE,
  'Number.MIN_SAFE_INTEGER': Number.MIN_SAFE_INTEGER,
  'Number.MIN_VALUE': Number.MIN_VALUE,
  'Number.NEGATIVE_INFINITY': Number.NEGATIVE_INFINITY,
  'Number.NaN': Number.NaN,
  'Number.POSITIVE_INFINITY': Number.POSITIVE_INFINITY,
}

/** What Duoryn itself has with the same result. */
const SAME: Partial<Record<Builtin, string>> = {
  'Math.abs': 'abs',
  'Math.ceil': 'ceil',
  'Math.floor': 'floor',
  'Math.sqrt': 'sqrt',
}

const TESTS: Partial<Record<Builtin, HelperName>> = {
  'Number.isFinite': 'js_finite',
  'Number.isInteger': 'js_integer',
  'Number.isNaN': 'js_nan',
  'Number.isSafeInteger': 'js_safe',
}

const OWN: Partial<Record<Builtin, HelperName>> = {
  'Math.acos': 'js_acos',
  'Math.asin': 'js_asin',
  'Math.atan': 'js_atan',
  'Math.cos': 'js_cos',
  'Math.exp': 'js_exp',
  'Math.log': 'js_log',
  'Math.log10': 'js_log10',
  'Math.log2': 'js_log2',
  'Math.sin': 'js_sin',
  'Math.tan': 'js_tan',
  'Math.round': 'js_round',
  'Math.sign': 'js_sign',
  'Math.trunc': 'js_trunc',
}

/** `Number(value)`: of `null` it is 0, and of `undefined` no number. */
export function numberOf(p: Printer, value: Code): Code {
  const { code, type } = value
  if (type.is === 'number') return value
  if (type.is === 'date') return { code, type: NUMBER }
  if (type.is === 'mixed') return { code: p.js('js_mixed_from', code), type: NUMBER }
  if (type.is === 'flag') return { code: `(if ${code} { 1.0 } else { 0.0 })`, type: NUMBER }
  if (type.is === 'text') return { code: p.js('js_from', code), type: NUMBER }
  if (type.is === 'big') return { code: p.js('js_from', `${code}.decimalText()`), type: NUMBER }
  const isEmpty = type.is === 'maybe' || type.is === 'nothing'
  if (!isEmpty || (type.is === 'nothing' && type.empty === 'either'))
    return p.refuse(DUORYN.numbersOnly(typeText(type)))
  const other = type.empty === 'null' ? '0.0' : '(0.0 / 0.0)'
  if (type.is === 'nothing') return { code: p.after(code, other), type: NUMBER }
  return { code: p.which(value, (there) => numberOf(p, there).code, other), type: NUMBER }
}

/** `parseInt(text)`, `parseInt(text, 10)` and `parseFloat(text)`, which make a text of whatever they get. */
function parsed(p: Printer, name: string, value: Code, radix: Value | undefined): string {
  const from = asText(p, value)
  if (name.endsWith('Float')) return p.js('js_parse_float', from)
  const ten = radix?.op === 'number' && radix.value === 10
  if (radix && !ten) return p.cut(p.js('js_parse_based', from, numeric(p, p.value(radix))))
  return p.js('js_parse_int', from, String(ten))
}

/** `Number(value)` and `+value`. */
export const asNumber = (p: Printer, value: Value): Code => ({
  code: eitherWay(p, value, (code) => numberOf(p, code).code),
  type: NUMBER,
})

export function builtin(p: Printer, { name, args, at }: Of<'builtin'>, want?: Type): Code {
  if (name === 'Date.now' || name === 'performance.now') {
    p.here = at
    // A constant is worked out where it is first read here, and when the server starts in JavaScript.
    if (!p.around.outside || !p.gives) p.refuse(DUORYN.builtin(`${name}() here`))
    return name === 'Date.now'
      ? wholeNumber('unixMillis()')
      : { code: '(toFloat(monotonicNanos()) / 1000000.0)', type: NUMBER }
  }
  const constant = NUMBERS[name]
  if (constant !== undefined) return { code: number(constant), type: NUMBER }
  if (name === 'Number' && args[0]) return asNumber(p, args[0])
  if (name === 'String' && args[0]) return { code: shownText(p, args[0]), type: TEXT }
  const shows = name === 'JSON.stringify'
  const given = args.map((arg) => (shows ? p.shown(arg) : p.value(arg)))
  p.here = at
  const [first] = given
  if (name === 'String') return { code: '""', type: TEXT }
  if (name === 'Boolean') return flag(first ? truth(p, first) : 'false')
  if (!first) return p.refuse(DUORYN.builtin(`${name}()`))
  if (/^(Number\.)?parse(Int|Float)$/.test(name))
    return { code: parsed(p, name, first, args[1]), type: NUMBER }
  // Of what is not there it gives no text at all, which its type does not say.
  if (shows) return json(p, missing(first.type) === 'undefined' ? sure(p, first, at) : first)
  if (name === 'encodeURIComponent') return { code: p.js('js_uri', asText(p, first)), type: TEXT }
  if (name === 'JSON.parse') return parsedJson(p, asText(p, first), want, at)
  if (name === 'Object.keys') return keysOf(p, there(p, first))
  if (name === 'Object.entries') return entries(p, there(p, first))
  if (name === 'Object.freeze') return first
  if (name === 'Object.hasOwn') return hasName(p, there(p, first), given[1])
  if (name === 'Object.fromEntries') return fromEntries(p, iterated(p, first))
  if (name === 'Object.values') return valuesOf(p, there(p, first))
  const [same, own] = [SAME[name], OWN[name]]
  if (same) return { code: `${same}(${numeric(p, first)})`, type: NUMBER }
  if (own) return { code: p.js(own, numeric(p, first)), type: NUMBER }
  const test = TESTS[name]
  if (test) return flag(p.js(test, numeric(p, first)))
  if (name === 'Math.pow' && given[1]) return power(p, first, given[1])
  if (name === 'Math.atan2' && given[1])
    return { code: p.js('js_atan2', numeric(p, first), numeric(p, given[1])), type: NUMBER }
  if (name === 'Math.max' || name === 'Math.min') {
    const helper = name === 'Math.max' ? 'js_max' : 'js_min'
    const all = given.map((code) => numeric(p, code))
    return { code: all.reduce((a, b) => p.js(helper, a, b)), type: NUMBER }
  }
  return p.refuse(DUORYN.builtin(`${name}()`))
}
