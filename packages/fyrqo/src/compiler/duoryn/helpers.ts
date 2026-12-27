/** Functions in Duoryn that do what JavaScript does where Duoryn's own operations do something else. */

interface Helper {
  readonly code: string
  /** The others that it calls. */
  readonly needs?: readonly string[]
}

const HELPERS = {
  /** `String(x)` of a number: `1e+21`, `-0` as `0`, and no exponent below 1e21. */
  js_number: {
    code: `private fn js_number(_x: Float) -> Text {
    if _x == 0.0 { return "0" }
    if _x != _x { return "NaN" }
    let _t = floatText(_x)
    if _t == "inf" { return "Infinity" }
    if _t == "-inf" { return "-Infinity" }
    let _at = _t.indexOf("e")
    if _at == _t.len { return _t }
    let _size = abs(_x)
    if _size >= 1e21 { return _t.replace("e", "e+") }
    if _size < 1.0 { return _t }
    let _sign = if _x < 0.0 { "-" } else { "" }
    let _digits = _t.slice(_sign.len, _at).replace(".", "")
    let _whole = parseInt(_t.slice(_at + 1, _t.len)).getOr(0) + 1
    if _digits.len > _whole { return _sign + _digits.slice(0, _whole) + "." + _digits.slice(_whole, _digits.len) }
    return _sign + _digits + "0".repeat(_whole - _digits.len)
}`,
  },
  js_flag: {
    code: `private fn js_flag(_x: Bool) -> Text { return if _x { "true" } else { "false" } }`,
  },
  /** Whether a number counts as true. */
  js_true: { code: `private fn js_true(_x: Float) -> Bool { return _x == _x && _x != 0.0 }` },
  /** What the code has tested. It stops where the types were wrong, as JavaScript does when it reads from it. */
  js_sure: {
    code: `private fn js_sure<T>(_x: Option<T>) -> T {
    match _x {
        Some(_v) { return _v }
        None { return js_never<T>() }
    }
}`,
    needs: ['js_never'],
  },
  /** Where TypeScript says that no code comes. */
  js_never: { code: `private fn js_never<T>() -> T { return emptyList<T>()[0] }` },
  /** `trim()` takes every blank of Unicode and every end of a line away. */
  js_trim: {
    code: `private fn js_trim(_t: Text) -> Text {
    let _blanks = [" ", "\\t", "\\n", "\\r", "\\u000b", "\\u000c", "\\u00a0", "\\u1680", "\\u2000", "\\u2001", "\\u2002", "\\u2003", "\\u2004", "\\u2005", "\\u2006", "\\u2007", "\\u2008", "\\u2009", "\\u200a", "\\u2028", "\\u2029", "\\u202f", "\\u205f", "\\u3000", "\\ufeff"]
    let _all = _t.chars()
    var _from = 0
    var _to = _all.len
    while _from < _to && _blanks.contains(_all[_from]) { _from += 1 }
    while _to > _from && _blanks.contains(_all[_to - 1]) { _to -= 1 }
    return _all.slice(_from, _to).join("")
}`,
  },
  /** `toFixed(n)` */
  js_fixed: {
    code: `private fn js_fixed(_x: Float, _n: Int) -> Text {
    if _x != _x || abs(_x) >= 1e21 { return js_number(_x) }
    if _x < 0.0 { return "-" + (-_x).fixed(_n) }
    return abs(_x).fixed(_n)
}`,
    needs: ['js_number'],
  },
  js_round: {
    code: `private fn js_round(_x: Float) -> Float {
    if _x < 0.0 && _x >= -0.5 { return -0.0 }
    let _low = floor(_x)
    return if _x - _low >= 0.5 { _low + 1.0 } else { _low }
}`,
  },
  js_trunc: {
    code: `private fn js_trunc(_x: Float) -> Float { return if _x < 0.0 { ceil(_x) } else { floor(_x) } }`,
  },
  js_sign: {
    code: `private fn js_sign(_x: Float) -> Float { return if _x > 0.0 { 1.0 } else { if _x < 0.0 { -1.0 } else { _x } } }`,
  },
  /**
   * `a % b`, which Duoryn has for whole numbers alone. Those are nearly all; of the others the largest `_b * 2 ** n` is
   * taken away until less than `_b` is left. No step of that rounds.
   */
  js_remainder: {
    // First what loops count with: whole numbers above zero.
    code: `private fn js_remainder(_a: Float, _b: Float) -> Float {
    if _a > 0.0 && _b >= 1.0 && _a <= 9007199254740991.0 && _b <= 9007199254740991.0 {
        let _i = _a.toInt()
        let _j = _b.toInt()
        if toFloat(_i) == _a && toFloat(_j) == _b { return toFloat(_i % _j) }
    }
    if _a - _a != 0.0 || _b != _b || _b == 0.0 { return 0.0 / 0.0 }
    let _y = abs(_b)
    var _x = abs(_a)
    if _x < _y { return _a }
    if _x <= 9007199254740991.0 && floor(_x) == _x && floor(_y) == _y {
        _x = toFloat(_x.toInt() % _y.toInt())
    }
    while _x >= _y {
        var _part = _y
        while _part + _part <= _x { _part = _part + _part }
        _x = _x - _part
    }
    return if _a < 0.0 { -_x } else { _x }
}`,
  },
  /** `a % b` of whole numbers. What is left of one below zero is below zero too, also when it is `-0`. */
  js_rest: {
    code: `private fn js_rest(_a: Int, _b: Int) -> Float {
    if _b == 0 { return 0.0 / 0.0 }
    let _by = if _b < 0 { -_b } else { _b }
    return if _a < 0 { -toFloat((-_a) % _by) } else { toFloat(_a % _by) }
}`,
  },
  /** `Math.max` and `Math.min` tell `-0` from `0`, which Duoryn promises nothing of. */
  js_max: {
    code: `private fn js_max(_a: Float, _b: Float) -> Float { return if _a == 0.0 && _b == 0.0 { _a + _b } else { max(_a, _b) } }`,
  },
  js_min: {
    code: `private fn js_min(_a: Float, _b: Float) -> Float { return if _a == 0.0 && _b == 0.0 { -((-_a) + (-_b)) } else { min(_a, _b) } }`,
  },
  js_integer: {
    code: `private fn js_integer(_x: Float) -> Bool { return _x - _x == 0.0 && floor(_x) == _x }`,
  },
  /** `xs[i]` */
  js_at: {
    code: `private fn js_at<T>(_xs: List<T>, _i: Float) -> Option<T> {
    if _i >= 0.0 && _i < toFloat(_xs.len) && floor(_i) == _i { return Some(_xs[_i.toInt()]) }
    return None
}`,
  },
  js_item: {
    code: `private fn js_item<T>(_xs: List<T>, _i: Int) -> Option<T> {
    if _i >= 0 && _i < _xs.len { return Some(_xs[_i]) }
    return None
}`,
  },
  /** The position that `slice` means with `i`. */
  js_place: {
    code: `private fn js_place(_i: Float, _size: Int) -> Int {
    if _i != _i { return 0 }
    let _n = toFloat(_size)
    if _i <= -1.0 { return max(0.0, _n + ceil(_i)).toInt() }
    return max(0.0, min(_n, floor(_i))).toInt()
}`,
  },
  js_slice: {
    code: `private fn js_slice<T>(_xs: List<T>, _from: Float, _to: Float) -> List<T> {
    let _a = js_place(_from, _xs.len)
    let _b = js_place(_to, _xs.len)
    return if _a < _b { _xs.slice(_a, _b) } else { emptyList<T>() }
}`,
    needs: ['js_place'],
  },
  js_index: {
    code: `private fn js_index<T>(_xs: List<T>, _x: T) -> Float {
    let _at = _xs.indexOf(_x)
    return if _at == _xs.len { -1.0 } else { toFloat(_at) }
}`,
  },
  /** The message of a caught error, which has a mark before it and maybe a status (`errors.ts`). */
  js_message: {
    code: `private fn js_message(_t: Text) -> Text { return _t.slice(if _t.startsWith("\\u0001") { _t.indexOf(" ") + 1 } else { 1 }, _t.len) }`,
  },
  /** A number in JSON. */
  js_json: {
    code: `private fn js_json(_x: Float) -> Text { return if _x - _x == 0.0 { js_number(_x) } else { "null" } }`,
    needs: ['js_number'],
  },
  /** `xs.includes(x)` finds what is no number, which equals nothing. */
  js_has: {
    code: `private fn js_has(_xs: List<Float>, _x: Float) -> Bool { return _xs.any(_y => _y == _x || (_y != _y && _x != _x)) }`,
  },
} as const satisfies Readonly<Record<string, Helper>>

export type HelperName = keyof typeof HELPERS

const isHelper = (name: string): name is HelperName => Object.hasOwn(HELPERS, name)

/** The code of the helpers in `used` and of those that they need. */
export function helperCode(used: ReadonlySet<HelperName>): string[] {
  const all = new Set<string>()
  const add = (name: string): void => {
    if (all.has(name) || !isHelper(name)) return
    all.add(name)
    const helper: Helper = HELPERS[name]
    for (const other of helper.needs ?? []) add(other)
  }
  for (const name of used) add(name)
  return [...all].sort().flatMap((name) => (isHelper(name) ? [HELPERS[name].code] : []))
}
