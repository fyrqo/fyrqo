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
  /** `parseInt(text, base)`. A number too large to be exact is up to JavaScript, and so is a base that is no number of a base. */
  js_parse_based: {
    code: `private fn js_parse_based(_t: Text, _by: Float) -> Result<Float> {
    if _by == 10.0 || _by == 0.0 { return Ok(js_parse_int(_t, _by == 10.0)) }
    if !js_integer(_by) || abs(_by) > 2147483647.0 { return Err("\\u0004") }
    if _by < 2.0 || _by > 36.0 { return Ok(0.0 / 0.0) }
    let _base = toInt(_by)
    let _d = js_trim(_t).asciiLower().asBytes()
    let _signed = _d.len > 0 && (_d[0] == 43 || _d[0] == 45)
    var _i = if _signed { 1 } else { 0 }
    if _base == 16 && _i + 1 < _d.len && _d[_i] == 48 && _d[_i + 1] == 120 { _i += 2 }
    let _start = _i
    var _n = 0
    while _i < _d.len {
        let _c = _d[_i]
        let _v = if _c >= 48 && _c <= 57 { _c - 48 } else { if _c >= 97 && _c <= 122 { _c - 87 } else { 99 } }
        if _v >= _base { break }
        _n = _n * _base + _v
        if _n > 9007199254740991 { return Err("\\u0004") }
        _i += 1
    }
    if _i == _start { return Ok(0.0 / 0.0) }
    return Ok(if _signed && _d[0] == 45 { -toFloat(_n) } else { toFloat(_n) })
}`,
    needs: ['js_trim', 'js_parse_int', 'js_integer'],
  },
  /** `number.toString(base)` of a whole number. JavaScript writes the others, and refuses a wrong base. */
  js_text_based: {
    code: `private fn js_text_based(_x: Float, _by: Float) -> Result<Text> {
    if _by == 10.0 { return Ok(js_number(_x)) }
    if !js_integer(_x) || abs(_x) > 9007199254740991.0 || !js_integer(_by) || _by < 2.0 || _by > 36.0 { return Err("\\u0004") }
    if _x == 0.0 { return Ok("0") }
    let _base = toInt(_by)
    let _signs = "0123456789abcdefghijklmnopqrstuvwxyz"
    var _n = toInt(abs(_x))
    var _t = ""
    while _n > 0 {
        let _v = _n % _base
        _t = _signs.slice(_v, _v + 1) + _t
        _n = _n / _base
    }
    return Ok(if _x < 0.0 { "-" + _t } else { _t })
}`,
    needs: ['js_number', 'js_integer'],
  },
  js_sin: ofOne('js_sin', 'sin'),
  js_tan: ofOne('js_tan', 'tan'),
} as const
