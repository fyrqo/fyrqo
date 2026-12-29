/** What Duoryn's module `math` has of JavaScript's `Math`. */

const uses = 'math'

const ofOne = (name: string, does: string) =>
  ({ code: `private fn ${name}(_x: Float) -> Float { return ${does}(_x) }`, uses }) as const

/** Exact to the last digit or the one before, in which JavaScript engines differ from each other too. */
export const MATH_HELPERS = {
  js_acos: ofOne('js_acos', 'acos'),
  js_asin: ofOne('js_asin', 'asin'),
  js_atan: ofOne('js_atan', 'atan'),
  js_atan2: {
    code: 'private fn js_atan2(_y: Float, _x: Float) -> Float { return atan2(_y, _x) }',
    uses,
  },
  js_cos: ofOne('js_cos', 'cos'),
  js_exp: ofOne('js_exp', 'exp'),
  js_log: ofOne('js_log', 'ln'),
  js_log10: ofOne('js_log10', 'log10'),
  js_log2: ofOne('js_log2', 'log2'),
  js_sin: ofOne('js_sin', 'sin'),
  js_tan: ofOne('js_tan', 'tan'),
} as const
