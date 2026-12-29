/** Functions in Duoryn that do what JavaScript does where Duoryn's own operations do something else. */

import { TEXT_HELPERS } from './text-helpers.ts'

interface Helper {
  readonly code: string
  /** The others that it calls. */
  readonly needs?: readonly string[]
  /** The standard module that it calls. */
  readonly uses?: string
}

/** The helpers of two files together. One name in both does not type-check: the second would take the place of the first. */
const apart = <A extends object, B extends object>(
  first: A,
  second: B & { [name in keyof A]?: never },
): A & B => ({ ...first, ...second })

const HELPERS = apart(TEXT_HELPERS, {
  /** `String(x)` of a number: `1e+21`, `-0` as `0`, and no exponent below 1e21. */
  js_number: {
    code: `private fn js_number(_x: Float) -> Text {
    if _x > -9007199254740992.0 && _x < 9007199254740992.0 {
        let _n = toInt(_x)
        if toFloat(_n) == _x { return intText(_n) }
    }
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
  /** An answer of another server as `JSON.stringify(await answer.json())` has it. */
  js_passed: {
    code: `private fn js_passed(_a: Received, _again: Bool) -> Result<Text> {
    let _t = receivedText(_a)
    if isPlainJson(_t) { return Ok(_t) }
    match readJson(_t.asBytes()) { Ok(_j) { return Ok(js_written(_j)) } Err(_why) { return Err(noJson(_again)) } }
}`,
    needs: ['js_written'],
  },
  /** `JSON.stringify` of JSON that was read. Names that are positions of a list come first, in their order. */
  js_written: {
    code: `private fn js_written(_j: Json) -> Text {
    match _j {
        Missing { return "null" }
        Null { return "null" }
        Flag(_v) { return js_flag(_v) }
        Number(_v) { return js_json(_v) }
        Word(_v) { return toJson(_v) }
        Items(_v) { return "[" + _v.map(_i => js_written(_i)).join(",") + "]" }
        Fields(_n, _v) {
            var _first = emptyList<Int>()
            var _rest = emptyList<Text>()
            for _i in 0.._n.len {
                if js_listed(_n[_i]) >= 0 { _first.push(_i) } else { _rest.push(toJson(_n[_i]) + ":" + js_written(_v[_i])) }
            }
            let _order = _first.sortedBy(_i => toFloat(js_listed(_n[_i]))).map(_i => toJson(_n[_i]) + ":" + js_written(_v[_i]))
            return "{" + (_order + _rest).join(",") + "}"
        }
    }
}`,
    needs: ['js_flag', 'js_json', 'js_listed'],
  },
  /** The position that the name of a field is, or -1. */
  js_listed: {
    code: `private fn js_listed(_t: Text) -> Int {
    if _t.len == 0 || _t.len > 10 || (_t.len > 1 && _t.startsWith("0")) { return -1 }
    for _c in _t.asBytes() { if _c < 48 || _c > 57 { return -1 } }
    let _n = parseInt(_t).getOr(-1)
    return if _n < 4294967295 { _n } else { -1 }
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
  /** `ctx.locals.name` that a hook has given. The JavaScript answers when none has (`HALF`). */
  js_local: {
    code: `private fn js_local<T>(_x: Option<T>) -> Result<T> {
    match _x {
        Some(_v) { return Ok(_v) }
        None { return Err("\\u0004") }
    }
}`,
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
  /** The end of the digits from `_at` on. */
  js_digits: {
    code: `private fn js_digits(_d: Bytes, _at: Int) -> Int {
    var _i = _at
    while _i < _d.len && _d[_i] >= 48 && _d[_i] <= 57 { _i += 1 }
    return _i
}`,
  },
  /** The end of the number that a text begins with, or 0. */
  js_numeral: {
    code: `private fn js_numeral(_t: Text) -> Int {
    let _d = _t.asBytes()
    let _start = if _d.len > 0 && (_d[0] == 43 || _d[0] == 45) { 1 } else { 0 }
    if _t.slice(_start).startsWith("Infinity") { return _start + 8 }
    var _end = js_digits(_d, _start)
    var _size = _end - _start
    if _end < _d.len && _d[_end] == 46 {
        let _more = js_digits(_d, _end + 1)
        _size += _more - _end - 1
        if _size > 0 { _end = _more }
    }
    if _size == 0 { return 0 }
    if _end < _d.len && (_d[_end] == 101 || _d[_end] == 69) {
        let _from = if _end + 1 < _d.len && (_d[_end + 1] == 43 || _d[_end + 1] == 45) { _end + 2 } else { _end + 1 }
        let _to = js_digits(_d, _from)
        if _to > _from { _end = _to }
    }
    return _end
}`,
    needs: ['js_digits'],
  },
  /** The value of a numeral. Duoryn wants a digit on both sides of the point, and gives an error for what is too large. */
  js_value: {
    code: `private fn js_value(_t: Text) -> Float {
    let _minus = _t.startsWith("-")
    let _plain = if _minus || _t.startsWith("+") { _t.slice(1) } else { _t }
    var _x = 1.0 / 0.0
    if _plain != "Infinity" {
        let _low = _plain.asciiLower()
        let _e = _low.indexOf("e")
        let _power = if _e < _low.len { _low.slice(_e + 1) } else { "0" }
        let _part = _low.slice(0, _e)
        let _dot = _part.indexOf(".")
        let _after = if _dot < _part.len { _part.slice(_dot + 1) } else { "" }
        let _digits = "0" + _part.slice(0, _dot) + "." + _after + "0"
        if _digits.replace("0", "") == "." { _x = 0.0 } else {
            _x = parseFloat(_digits + "e" + _power).getOr(if _power.startsWith("-") { 0.0 } else { 1.0 / 0.0 })
        }
    }
    return if _minus { -_x } else { _x }
}`,
  },
  /** The digits of a base of 2, 8 or 16 from `_at` on. `_all`: whether nothing else may follow. */
  js_based: {
    code: `private fn js_based(_t: Text, _at: Int, _bits: Int, _all: Bool) -> Float {
    let _d = _t.asciiLower().asBytes()
    let _base = if _bits == 4 { 16 } else { if _bits == 3 { 8 } else { 2 } }
    var _i = _at
    var _m = 0
    var _shift = 0
    var _rest = false
    while _i < _d.len {
        let _c = _d[_i]
        let _v = if _c >= 48 && _c <= 57 { _c - 48 } else { if _c >= 97 && _c <= 102 { _c - 87 } else { 99 } }
        if _v >= _base { break }
        // Whatever does not fit counts for how the last bit is rounded.
        if _m < 36028797018963968 { _m = _m * _base + _v } else {
            _shift += _bits
            if _v > 0 { _rest = true }
        }
        _i += 1
    }
    if _i == _at || (_all && _i < _d.len) { return 0.0 / 0.0 }
    if _rest && _m % 2 == 0 { _m += 1 }
    var _x = toFloat(_m)
    while _shift > 0 && _x - _x == 0.0 {
        _x = _x + _x
        _shift -= 1
    }
    return _x
}`,
  },
  /** `Number(text)` */
  js_from: {
    code: `private fn js_from(_t: Text) -> Float {
    let _s = js_trim(_t)
    if _s == "" { return 0.0 }
    let _end = js_numeral(_s)
    if _end == _s.len { return js_value(_s) }
    if _s.startsWith("0x") || _s.startsWith("0X") { return js_based(_s, 2, 4, true) }
    if _s.startsWith("0o") || _s.startsWith("0O") { return js_based(_s, 2, 3, true) }
    if _s.startsWith("0b") || _s.startsWith("0B") { return js_based(_s, 2, 1, true) }
    return 0.0 / 0.0
}`,
    needs: ['js_trim', 'js_numeral', 'js_value', 'js_based'],
  },
  js_parse_float: {
    code: `private fn js_parse_float(_t: Text) -> Float {
    let _s = js_trim(_t)
    let _end = js_numeral(_s)
    return if _end == 0 { 0.0 / 0.0 } else { js_value(_s.slice(0, _end)) }
}`,
    needs: ['js_trim', 'js_numeral', 'js_value'],
  },
  /** `parseInt(text)`, and with `_ten` `parseInt(text, 10)`, which knows no `0x`. */
  js_parse_int: {
    code: `private fn js_parse_int(_t: Text, _ten: Bool) -> Float {
    let _s = js_trim(_t)
    let _start = if _s.startsWith("+") || _s.startsWith("-") { 1 } else { 0 }
    if !_ten && _s.slice(_start).asciiLower().startsWith("0x") {
        let _x = js_based(_s, _start + 2, 4, false)
        return if _s.startsWith("-") { -_x } else { _x }
    }
    let _end = js_digits(_s.asBytes(), _start)
    return if _end == _start { 0.0 / 0.0 } else { js_value(_s.slice(0, _end)) }
}`,
    needs: ['js_trim', 'js_digits', 'js_value', 'js_based'],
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
} as const satisfies Readonly<Record<string, Helper>>)

export type HelperName = keyof typeof HELPERS

const isHelper = (name: string): name is HelperName => Object.hasOwn(HELPERS, name)

/** The helpers in `used` and those that they need. */
function allOf(used: ReadonlySet<HelperName>): Helper[] {
  const all = new Set<HelperName>()
  const add = (name: string): void => {
    if (!isHelper(name) || all.has(name)) return
    all.add(name)
    for (const other of helperOf(name).needs ?? []) add(other)
  }
  for (const name of used) add(name)
  return [...all].sort().map(helperOf)
}

const helperOf = (name: HelperName): Helper => HELPERS[name]

/** The code of the helpers in `used` and of those that they need. */
export const helperCode = (used: ReadonlySet<HelperName>): string[] =>
  allOf(used).map(({ code }) => code)

/** The standard modules that they use. */
export const modulesOf = (used: ReadonlySet<HelperName>): string[] => [
  ...new Set(allOf(used).flatMap(({ uses }) => uses ?? [])),
]
