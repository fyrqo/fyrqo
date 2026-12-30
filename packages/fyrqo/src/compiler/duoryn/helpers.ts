/** Functions in Duoryn that do what JavaScript does where Duoryn's own operations do something else. */

import { INHERITED } from '../targets/rules/values.ts'
import { ADDRESS_HELPERS } from './address-helpers.ts'
import { BIG_HELPERS } from './big-helpers.ts'
import { BYTE_HELPERS } from './byte-helpers.ts'
import { DATE_HELPERS } from './date-helpers.ts'
import { HALF } from './errors.ts'
import { FORMAT_HELPERS } from './format-helpers.ts'
import { HEADER_HELPERS } from './header-helpers.ts'
import { MATH_HELPERS } from './math-helpers.ts'
import { MIXED_HELPERS } from './mixed-helpers.ts'
import { PATTERN_HELPERS } from './pattern-helpers.ts'
import { SPEECH_HELPERS } from './speech-helpers.ts'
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

const HELPERS = apart(
  apart(
    apart(
      apart(
        apart(
          apart(
            apart(apart(TEXT_HELPERS, BYTE_HELPERS), apart(ADDRESS_HELPERS, HEADER_HELPERS)),
            PATTERN_HELPERS,
          ),
          BIG_HELPERS,
        ),
        DATE_HELPERS,
      ),
      MIXED_HELPERS,
    ),
    apart(apart(FORMAT_HELPERS, SPEECH_HELPERS), MATH_HELPERS),
  ),
  {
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
    /** The same of the JSON that an object of `bindings` gave. */
    js_plainly: {
      code: `private fn js_plainly(_t: Text) -> Result<Text> {
    if _t == "" { return Ok("null") }
    if isPlainJson(_t) { return Ok(_t) }
    match readJson(_t.asBytes()) { Ok(_j) { return Ok(js_written(_j)) } Err(_why) { return Err(${JSON.stringify(HALF)}) } }
}`,
      needs: ['js_written'],
    },
    /** What `JSON.parse(text)` gives, as `JSON.stringify` has it. It throws in JavaScript where that is no JSON. */
    js_parsed: {
      code: `private fn js_parsed(_t: Text) -> Result<Text> {
    match readJson(_t.asBytes()) { Ok(_j) { return Ok(js_written(_j)) } Err(_why) { return Err(${JSON.stringify(HALF)}) } }
}`,
      needs: ['js_written'],
    },
    /** What stands for an error that sends a request to the JavaScript, after something that must be done once. */
    js_done: {
      code: `private fn js_done<T>(_r: Result<T>) -> Result<T> {
    match _r { Ok(_v) { return Ok(_v) } Err(_why) { return Err(if _why == ${JSON.stringify(HALF)} { boundError("", false) } else { _why }) } }
}`,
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
    /** Goes on when the JSON that a record carries is there, and else leaves the request to the JavaScript. */
    js_from_json: {
      code: `private fn js_from_json(_t: Text) -> Result<Bool> { return if _t == "" { Err(${JSON.stringify(HALF)}) } else { Ok(true) } }`,
    },
    /** The names of an object in JSON, or none where there is no JSON. */
    js_names: {
      code: `private fn js_names(_t: Text) -> List<Text> {
    var _names = emptyList<Text>()
    if _t == "" { return _names }
    match readJson(_t.asBytes()) {
        Ok(_j) {
            match _j {
                Fields(_n, _v) { for _name in _n { if !_names.contains(_name) { _names.push(_name) } } }
                else {}
            }
        }
        Err(_why) {}
    }
    return _names
}`,
    },
    /** The JSON of an object without the fields of these names, or nothing where there is no JSON. */
    js_fields_left: {
      code: `private fn js_fields_left(_t: Text, _names: List<Text>) -> Text {
    if _t == "" { return "" }
    match readJson(_t.asBytes()) {
        Ok(_j) {
            match _j {
                Fields(_n, _v) {
                    var _left = emptyList<Text>()
                    var _values = emptyList<Json>()
                    for _i in 0.._n.len { if !_names.contains(_n[_i]) { _left.push(_n[_i]) _values.push(_v[_i]) } }
                    return js_written(Json.Fields(_left, _values))
                }
                else {}
            }
        }
        Err(_why) {}
    }
    return ""
}`,
      needs: ['js_written'],
    },
    /** The JSON of an object with the fields of these, one over the other. */
    js_merged: {
      code: `private fn js_merged(_all: List<Text>) -> Text {
    var _names = emptyList<Text>()
    var _values = emptyList<Json>()
    for _t in _all {
        match readJson(_t.asBytes()) {
            Ok(_j) {
                match _j {
                    Fields(_n, _v) {
                        for _i in 0.._n.len {
                            let _at = _names.indexOf(_n[_i])
                            if _at >= _names.len { _names.push(_n[_i]) _values.push(_v[_i]) } else { _values[_at] = _v[_i] }
                        }
                    }
                    else {}
                }
            }
            Err(_why) {}
        }
    }
    return js_written(Json.Fields(_names, _values))
}`,
      needs: ['js_written'],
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
    /** The names in a table, in the order of JavaScript: those that are the number of an item come first. */
    js_keys: {
      code: `private fn js_keys<V>(_m: Map<Text, V>) -> List<Text> {
    let _all = _m.keys()
    if !_all.any(_k => js_slot(_k)) { return _all }
    return _all.filter(_k => js_slot(_k)).sortedBy(_k => js_whole(_k)) + _all.filter(_k => !js_slot(_k))
}`,
      needs: ['js_slot', 'js_whole'],
    },
    js_replace_first: {
      code: `private fn js_replace_first(_t: Text, _from: Text, _to: Text) -> Text {
    if !_t.contains(_from) { return _t }
    let _at = _t.indexOf(_from)
    return _t.slice(0, _at) + _to + _t.slice(_at + _from.len, _t.len)
}`,
    },
    /** `$` has a meaning in the text that comes in, and an empty text is found between any two units. */
    js_replace: {
      code: `private fn js_replace(_t: Text, _from: Text, _to: Text, _all: Bool) -> Result<Text> {
    if _from == "" || _to.contains("$") { return Err("\\u0004") }
    return Ok(if _all { _t.replace(_from, _to) } else { js_replace_first(_t, _from, _to) })
}`,
      needs: ['js_replace_first'],
    },
    /** A text so many times. JavaScript throws below zero, and where no memory has room for it. */
    js_repeat: {
      code: `private fn js_repeat(_t: Text, _n: Float) -> Result<Text> {
    if !js_finite(_n) { return if _n != _n { Ok("") } else { Err("\\u0004") } }
    if _n <= -1.0 || _n * toFloat(max(_t.len, 1)) > 100000000.0 { return Err("\\u0004") }
    return Ok(_t.repeat(toInt(_n)))
}`,
      needs: ['js_finite'],
    },
    /** A name that gets a value. `__proto__` changes what the object is. */
    js_own: {
      code: 'private fn js_own(_name: Text) -> Result<Text> { return if _name == "__proto__" { Err("\\u0004") } else { Ok(_name) } }',
    },
    /** Whether a name is in a table. JavaScript has an error for one that is not. */
    js_in: {
      code: 'private fn js_in<V>(_m: Map<Text, V>, _name: Text) -> Result<Bool> { return if _m.has(_name) { Ok(true) } else { Err("\\u0004") } }',
    },
    /** The place of an item that is there. */
    js_spot: {
      code: 'private fn js_spot(_i: Float, _len: Int) -> Result<Int> { return if js_integer(_i) && _i >= 0.0 && _i < toFloat(_len) { Ok(toInt(_i)) } else { Err("\\u0004") } }',
      needs: ['js_integer'],
    },
    /** The place in a list that gets a value: one that has an item, or the next one. */
    js_next: {
      code: 'private fn js_next(_i: Float, _len: Int) -> Result<Int> { return if js_integer(_i) && _i >= 0.0 && _i <= toFloat(_len) { Ok(toInt(_i)) } else { Err("\\u0004") } }',
      needs: ['js_integer'],
    },
    /** How long a text is to be, up to a million: JavaScript may have no room for a longer one. */
    js_size: {
      code: `private fn js_size(_n: Float) -> Result<Int> { return if _n > 1000000.0 { Err("\\u0004") } else if _n >= 1.0 { Ok(toInt(_n)) } else { Ok(0) } }`,
    },
    /** Lists with a name and a value each. */
    js_pairs: {
      code: `private fn js_pairs<V>(_all: List<List<V>>) -> Result<List<List<V>>> { return if _all.all(_one => _one.len >= 2) { Ok(_all) } else { Err("\\u0004") } }`,
    },
    js_without: {
      code: `private fn js_without<V>(_all: Map<Text, V>, _names: List<Text>) -> Map<Text, V> {
    var _out = _all
    for _name in _names { _out.remove(_name) }
    return _out
}`,
    },
    js_grouped: {
      code: `private fn js_grouped<V>(_names: List<Text>, _all: List<V>) -> Map<Text, List<V>> {
    var _out = emptyMap<Text, List<V>>()
    for _i in 0.._all.len {
        if !_out.has(_names[_i]) { _out.put(_names[_i], emptyList<V>()) }
        _out[_names[_i]].push(_all[_i])
    }
    return _out
}`,
    },
    /** What `new URLSearchParams()` takes of lists that say nothing of their length. */
    js_only_pairs: {
      code: `private fn js_only_pairs(_all: List<List<Text>>) -> Result<List<List<Text>>> { return if _all.all(_one => _one.len == 2) { Ok(_all) } else { Err("\\u0004") } }`,
    },
    js_whole: {
      code: `private fn js_whole(_t: Text) -> Int { return parseInt(_t).getOr(-1) }`,
    },
    js_slot: {
      code: `private fn js_slot(_t: Text) -> Bool {
    if _t.len == 0 || _t.len > 10 { return false }
    let _n = js_whole(_t)
    return _n >= 0 && _n < 4294967295 && intText(_n) == _t
}`,
      needs: ['js_whole'],
    },
    /** The value of a name in a table. JavaScript has a value of its own for some that are not in it. */
    /** Whether an object with these names has `_k`. */
    js_among: {
      code: `private fn js_among(_names: List<Text>, _k: Text) -> Result<Bool> {
    if _names.contains(_k) { return Ok(true) }
    return if ${JSON.stringify([...INHERITED])}.contains(_k) { Err("\\u0004") } else { Ok(false) }
}`,
    },
    /** An id that nobody can guess. */
    js_uuid: {
      code: 'private fn js_uuid() -> Text uses random { return uuid() }',
      uses: 'crypto',
    },
    js_look: {
      code: `private fn js_look<V>(_m: Map<Text, V>, _k: Text) -> Result<Option<V>> {
    let _found = _m.get(_k)
    if _found.isNone() && ${JSON.stringify([...INHERITED])}.contains(_k) { return Err("\\u0004") }
    return Ok(_found)
}`,
    },
    /**
     * A whole number so many times by itself, as long as it is exact: that of two is so at any size. One of ten below
     * zero is the number that is nearest to it in every engine.
     */
    js_power: {
      code: `private fn js_power(_a: Float, _n: Float) -> Result<Float> {
    if _a == 10.0 && js_integer(_n) && _n < 0.0 && _n > -400.0 { return Ok(parseFloat("1e" + intText(toInt(_n))).getOr(0.0)) }
    if _a == 2.0 && js_integer(_n) && _n < 0.0 && _n > -1023.0 { return Ok(1.0 / js_power(2.0, -_n).getOr(1.0)) }
    if !js_integer(_a) || !js_integer(_n) || _n < 0.0 || _n > 1023.0 { return Err("\\u0004") }
    var _all = 1.0
    for _i in 0..toInt(_n) {
        _all = _all * _a
        if abs(_all) > 9007199254740992.0 && abs(_a) != 2.0 { return Err("\\u0004") }
    }
    return Ok(_all)
}`,
      needs: ['js_integer'],
    },
    /** The 32 bits that a number has for `|` and the like. */
    js_bits: {
      code: `private fn js_bits(_x: Float) -> Int {
    if !js_finite(_x) { return 0 }
    return bitAnd(toInt(_x % 4294967296.0), 4294967295)
}`,
      needs: ['js_finite'],
    },
    js_signed: {
      code: `private fn js_signed(_n: Int) -> Float { return toFloat(if _n >= 2147483648 { _n - 4294967296 } else { _n }) }`,
    },
    js_and: {
      code: `private fn js_and(_a: Float, _b: Float) -> Float { return js_signed(bitAnd(js_bits(_a), js_bits(_b))) }`,
      needs: ['js_bits', 'js_signed'],
    },
    js_or: {
      code: `private fn js_or(_a: Float, _b: Float) -> Float { return js_signed(bitOr(js_bits(_a), js_bits(_b))) }`,
      needs: ['js_bits', 'js_signed'],
    },
    js_xor: {
      code: `private fn js_xor(_a: Float, _b: Float) -> Float { return js_signed(bitXor(js_bits(_a), js_bits(_b))) }`,
      needs: ['js_bits', 'js_signed'],
    },
    js_left: {
      code: `private fn js_left(_a: Float, _b: Float) -> Float { return js_signed(bitAnd(shiftLeft(js_bits(_a), js_bits(_b) % 32), 4294967295)) }`,
      needs: ['js_bits', 'js_signed'],
    },
    js_right: {
      code: `private fn js_right(_a: Float, _b: Float) -> Float {
    let _n = js_bits(_a)
    let _by = js_bits(_b) % 32
    // What is below zero gets ones from the left: that is what is left when all bits are turned around twice.
    return if _n >= 2147483648 { toFloat(-1 - shiftRight(4294967295 - _n, _by)) } else { toFloat(shiftRight(_n, _by)) }
}`,
      needs: ['js_bits'],
    },
    js_right_unsigned: {
      code: `private fn js_right_unsigned(_a: Float, _b: Float) -> Float { return toFloat(shiftRight(js_bits(_a), js_bits(_b) % 32)) }`,
      needs: ['js_bits'],
    },
    js_finite: {
      code: `private fn js_finite(_x: Float) -> Bool { return _x == _x && _x - _x == 0.0 }`,
    },
    js_nan: { code: `private fn js_nan(_x: Float) -> Bool { return _x != _x }` },
    js_safe: {
      code: `private fn js_safe(_x: Float) -> Bool { return js_integer(_x) && abs(_x) <= 9007199254740991.0 }`,
      needs: ['js_integer'],
    },
    /** Whether a number counts as true. */
    js_true: { code: `private fn js_true(_x: Float) -> Bool { return _x == _x && _x != 0.0 }` },
    /**
     * What the code has tested. It stops where the types were wrong, as JavaScript does when it reads from it. The
     * empty list has a name since Duoryn 0.18.0 takes a generic call for the function itself where a function is wanted.
     */
    /** What may be `null` or `undefined`, without a difference between the two. */
    js_either: {
      code: `private fn js_either<T>(_x: Option<Option<T>>) -> Option<T> {
    match _x {
        Some(_v) { return _v }
        None { return None }
    }
}`,
    },
    js_sure: {
      code: `private fn js_sure<T>(_x: Option<T>) -> T {
    match _x {
        Some(_v) { return _v }
        None { let _none = emptyList<T>(); return _none[0] }
    }
}`,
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
    /** `value as Type`, where that is so. The JavaScript goes on with another one (`HALF`). */
    js_so: {
      code: `private fn js_so<T>(_x: T, _so: Bool) -> Result<T> { return if _so { Ok(_x) } else { Err("\\u0004") } }`,
    },
    js_never: { code: `private fn js_never<T>() -> T { return emptyList<T>()[0] }` },
    /** `trim()` takes every blank of Unicode and every end of a line away. */
    js_trim: {
      code: 'private fn js_trim(_t: Text) -> Text { return js_trimmed(_t, true, true) }',
      needs: ['js_trimmed'],
    },
    js_trim_start: {
      code: 'private fn js_trim_start(_t: Text) -> Text { return js_trimmed(_t, true, false) }',
      needs: ['js_trimmed'],
    },
    js_trim_end: {
      code: 'private fn js_trim_end(_t: Text) -> Text { return js_trimmed(_t, false, true) }',
      needs: ['js_trimmed'],
    },
    js_trimmed: {
      code: `private fn js_trimmed(_t: Text, _start: Bool, _end: Bool) -> Text {
    let _bytes = _t.asBytes()
    if _bytes.len == 0 || (_bytes[0] > 32 && _bytes[0] < 128 && _bytes[_bytes.len - 1] > 32 && _bytes[_bytes.len - 1] < 128) { return _t }
    let _blanks = [" ", "\\t", "\\n", "\\r", "\\u000b", "\\u000c", "\\u00a0", "\\u1680", "\\u2000", "\\u2001", "\\u2002", "\\u2003", "\\u2004", "\\u2005", "\\u2006", "\\u2007", "\\u2008", "\\u2009", "\\u200a", "\\u2028", "\\u2029", "\\u202f", "\\u205f", "\\u3000", "\\ufeff"]
    let _all = _t.chars()
    var _from = 0
    var _to = _all.len
    while _start && _from < _to && _blanks.contains(_all[_from]) { _from += 1 }
    while _end && _to > _from && _blanks.contains(_all[_to - 1]) { _to -= 1 }
    return _all.slice(_from, _to).join("")
}`,
    },
    /**
     * A number for the page behind an action, which gets the value itself: JSON has none that is not finite, and
     * `JSON.stringify` writes a `null`. `server/acted.ts` reads them.
     */
    js_kept: {
      code: `private fn js_kept(_x: Float) -> Text {
    if _x != _x { return ${JSON.stringify('"\\u0006NaN"')} }
    if abs(_x) == 1.0 / 0.0 { return if _x > 0.0 { "1e999" } else { "-1e999" } }
    return if _x == 0.0 && 1.0 / _x < 0.0 { "-0" } else { js_number(_x) }
}`,
      needs: ['js_number'],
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
    js_max_of: {
      code: `private fn js_max_of(_all: List<Float>) -> Float {
    var _x = -1.0 / 0.0
    for _one in _all { _x = js_max(_x, _one) }
    return _x
}`,
      needs: ['js_max'],
    },
    js_min_of: {
      code: `private fn js_min_of(_all: List<Float>) -> Float {
    var _x = 1.0 / 0.0
    for _one in _all { _x = js_min(_x, _one) }
    return _x
}`,
      needs: ['js_min'],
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
    js_index_last: {
      code: `private fn js_index_last<T>(_xs: List<T>, _x: T) -> Float {
    var _at = _xs.len - 1
    while _at >= 0 && _xs[_at] != _x { _at -= 1 }
    return toFloat(_at)
}`,
    },
    /** The place that `at` means with `i`, or -1. */
    js_from_end: {
      code: `private fn js_from_end(_i: Float, _size: Int) -> Int {
    if _i != _i { return if _size > 0 { 0 } else { -1 } }
    let _at = if _i <= -1.0 { toFloat(_size) + ceil(_i) } else { max(0.0, floor(_i)) }
    return if _at >= 0.0 && _at < toFloat(_size) { _at.toInt() } else { -1 }
}`,
    },
    js_item_at: {
      code: 'private fn js_item_at<T>(_xs: List<T>, _i: Float) -> Option<T> { return js_item(_xs, js_from_end(_i, _xs.len)) }',
      needs: ['js_item', 'js_from_end'],
    },
    /** A list of so many places without a value, up to a million: JavaScript may have no room for more. */
    js_places_of: {
      code: `private fn js_places_of(_n: Float) -> Result<List<Bool>> {
    if _n != _n || _n < 1.0 { return Ok(emptyList<Bool>()) }
    if _n > 1000000.0 { return Err("\\u0004") }
    var _all = emptyList<Bool>()
    for _i in 0..toInt(_n) { _all.push(true) }
    return Ok(_all)
}`,
    },
    js_flat: {
      code: `private fn js_flat<T>(_xs: List<List<T>>) -> List<T> {
    var _all = emptyList<T>()
    for _items in _xs { for _item in _items { _all.push(_item) } }
    return _all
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
    /** The number of which `js_number` gave this text. */
    js_key_number: {
      code: `private fn js_key_number(_t: Text) -> Float {
    if _t == "NaN" { return 0.0 / 0.0 }
    if _t == "Infinity" { return 1.0 / 0.0 }
    return if _t == "-Infinity" { -1.0 / 0.0 } else { js_value(_t) }
}`,
      needs: ['js_value'],
    },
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
      code: `private fn js_message(_t: Text) -> Text {
    if _t.startsWith("\\u0007") { return _t.slice(_t.indexOf("\\n", _t.indexOf("\\n") + 1) + 1, _t.len) }
    return _t.slice(if _t.startsWith("\\u0001") { _t.indexOf(" ") + 1 } else { 1 }, _t.len)
}`,
    },
    /** `error.name` */
    js_error_name: {
      code: `private fn js_error_name(_t: Text) -> Text { return if _t.startsWith("\\u0007") { _t.slice(1, _t.indexOf("|")) } else { "Error" } }`,
    },
    /** `String(error)` */
    js_error_text: {
      code: `private fn js_error_text(_t: Text) -> Text { let _says = js_message(_t)\n    return js_error_name(_t) + (if _says == "" { "" } else { ": " + _says }) }`,
      needs: ['js_message', 'js_error_name'],
    },
    /** The text of an error of a class with the fields of the one that extends it. */
    js_error_with: {
      code: `private fn js_error_with(_t: Text, _more: Text) -> Text { let _at = _t.indexOf("\\n")\n    return _t.slice(0, _at) + _more + _t.slice(_at, _t.len) }`,
    },
    /** `error instanceof NotFound`, by the mark of the class. */
    js_is_own: {
      code: `private fn js_is_own(_t: Text, _mark: Text) -> Bool { return _t.startsWith("\\u0007") && _t.slice(0, _t.indexOf("\\n")).contains("|" + _mark + "|") }`,
    },
    /** The JSON of a field of an error. The last one counts, which is that of its own class. */
    js_own_field: {
      code: `private fn js_own_field(_t: Text, _name: Text) -> Text {
    if _t.startsWith("\\u0001") { return _t.slice(1, _t.indexOf(" ")) }
    let _from = _t.indexOf("\\n") + 1
    let _to = _t.indexOf("\\n", _from)
    if _to <= _from { return "" }
    match readJson(("{" + _t.slice(_from, _to - 1) + "}").asBytes()) {
        Ok(_j) { match _j { Fields(_n, _v) { for _i in 0.._n.len { if _n[_n.len - 1 - _i] == _name { return js_written(_v[_n.len - 1 - _i]) } } } else { } } }
        Err(_why) { }
    }
    return ""
}`,
      needs: ['js_written'],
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
  } as const satisfies Readonly<Record<string, Helper>>,
)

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
