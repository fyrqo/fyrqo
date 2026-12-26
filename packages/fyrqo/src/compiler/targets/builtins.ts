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
  'Math.ceil': 1,
  'Math.floor': 1,
  'Math.max': Number.POSITIVE_INFINITY,
  'Math.min': Number.POSITIVE_INFINITY,
  'Math.pow': 2,
  'Math.round': 1,
  'Math.sign': 1,
  'Math.sqrt': 1,
  'Math.trunc': 1,
  'Number.isInteger': 1,
  'Number.parseFloat': 1,
  'Number.parseInt': 2,
  'Object.entries': 1,
  'Object.keys': 1,
  'Object.values': 1,
  'performance.now': 0,
} as const

/** The constants among them. */
export const CONSTANTS = [
  'Math.E',
  'Math.PI',
  'Number.EPSILON',
  'Number.MAX_SAFE_INTEGER',
  'Number.MIN_SAFE_INTEGER',
] as const

export type BuiltinFunction = keyof typeof BUILTINS

/** `Date.toISOString` is `new Date(x).toISOString()`: a date is no value here, only its text is. */
export type Builtin = BuiltinFunction | (typeof CONSTANTS)[number] | 'Date.toISOString'

/** Whether `name` (`parseInt`, `Math.max`) is such a function. */
export const isBuiltin = (name: string): name is BuiltinFunction => Object.hasOwn(BUILTINS, name)
