/**
 * What JavaScript itself gives by a global name and portable code has: each function with the number of arguments it
 * takes. A call with more stops the build: none is dropped in silence.
 */
export const BUILTINS = {
  Boolean: 1,
  Number: 1,
  String: 1,
  encodeURIComponent: 1,
  parseFloat: 1,
  parseInt: 2,
  'Array.isArray': 1,
  'Date.now': 0,
  'JSON.parse': 1,
  'JSON.stringify': 1,
  'Math.abs': 1,
  'Math.acos': 1,
  'Math.acosh': 1,
  'Math.asin': 1,
  'Math.asinh': 1,
  'Math.atan': 1,
  'Math.atan2': 2,
  'Math.atanh': 1,
  'Math.cbrt': 1,
  'Math.ceil': 1,
  'Math.clz32': 1,
  'Math.cos': 1,
  'Math.cosh': 1,
  'Math.exp': 1,
  'Math.expm1': 1,
  'Math.floor': 1,
  'Math.fround': 1,
  'Math.hypot': Number.POSITIVE_INFINITY,
  'Math.imul': 2,
  'Math.log': 1,
  'Math.log10': 1,
  'Math.log1p': 1,
  'Math.log2': 1,
  'Math.max': Number.POSITIVE_INFINITY,
  'Math.min': Number.POSITIVE_INFINITY,
  'Math.pow': 2,
  'Math.round': 1,
  'Math.sign': 1,
  'Math.sin': 1,
  'Math.sinh': 1,
  'Math.sqrt': 1,
  'Math.tan': 1,
  'Math.tanh': 1,
  'Math.trunc': 1,
  'Number.isFinite': 1,
  'Number.isInteger': 1,
  'Number.isNaN': 1,
  'Number.isSafeInteger': 1,
  'Number.parseFloat': 1,
  'Number.parseInt': 2,
  'Object.entries': 1,
  'Object.freeze': 1,
  'Object.fromEntries': 1,
  'Object.hasOwn': 2,
  'Object.keys': 1,
  'Object.values': 1,
  'performance.now': 0,
} as const

/** The constants among them. */
export const CONSTANTS = [
  'Math.E',
  'Math.LN10',
  'Math.LN2',
  'Math.LOG10E',
  'Math.LOG2E',
  'Math.PI',
  'Math.SQRT1_2',
  'Math.SQRT2',
  'Number.EPSILON',
  'Number.MAX_SAFE_INTEGER',
  'Number.MAX_VALUE',
  'Number.MIN_SAFE_INTEGER',
  'Number.MIN_VALUE',
  'Number.NEGATIVE_INFINITY',
  'Number.NaN',
  'Number.POSITIVE_INFINITY',
] as const

export type BuiltinFunction = keyof typeof BUILTINS

/** `Date.toISOString` is `new Date(x).toISOString()`: a date is no value here, only its text is. */
export type Builtin = BuiltinFunction | (typeof CONSTANTS)[number] | 'Date.toISOString'

/** Whether `name` (`parseInt`, `Math.max`) is such a function. */
export const isBuiltin = (name: string): name is BuiltinFunction => Object.hasOwn(BUILTINS, name)
