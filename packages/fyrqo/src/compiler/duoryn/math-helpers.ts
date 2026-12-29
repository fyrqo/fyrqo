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
  /** As the engines do it: no square is too large for a number, and what a sum loses is added again. */
  js_hypot_of: {
    code: `private fn js_hypot_of(_all: List<Float>) -> Float {
    var _most = 0.0
    var _none = false
    for _one in _all {
        let _size = abs(_one)
        if _size != _size { _none = true } else if _size > _most { _most = _size }
    }
    if _most == 1.0 / 0.0 { return _most }
    if _none { return 0.0 / 0.0 }
    if _most == 0.0 { return 0.0 }
    var _sum = 0.0
    var _lost = 0.0
    for _one in _all {
        let _part = _one / _most
        let _adds = _part * _part - _lost
        let _next = _sum + _adds
        _lost = (_next - _sum) - _adds
        _sum = _next
    }
    return sqrt(_sum) * _most
}`,
  },
  js_exp: ofOne('js_exp', 'exp'),
  js_log: ofOne('js_log', 'ln'),
  js_log10: ofOne('js_log10', 'log10'),
  js_log2: ofOne('js_log2', 'log2'),
  js_sin: ofOne('js_sin', 'sin'),
  js_tan: ofOne('js_tan', 'tan'),
} as const
