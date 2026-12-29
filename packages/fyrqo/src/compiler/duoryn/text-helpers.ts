/**
 * Texts as JavaScript counts them, in units of UTF-16. Duoryn counts bytes, and both are the same in a text that has
 * only ASCII. No text in Duoryn can hold half of a character: a cut through one is an error, and the JavaScript has to do
 * all of it (`HALF` in `errors.ts`).
 */

/** Its number has the highest bit of eight bytes, which no character of ASCII has. */
const BEYOND_ASCII = '-9187201950435737472'

export const TEXT_HELPERS = {
  /** Text between two tags, or in the quotes of an attribute. */
  js_html: {
    code: 'private fn js_html(_t: Text) -> Text { return escapeHtml(_t) }',
    uses: 'web',
  },
  /** What an option without a `value` stands for: `optionText()`. */
  js_option: {
    code: `private fn js_option(_html: Text) -> Text {
    let _parts = _html.split(">")
    var _t = ""
    for _i in 0.._parts.len {
        let _p = _parts[_i]
        if _i == _parts.len - 1 { _t += _p } else if _p.contains("<") { _t += _p.slice(0, _p.indexOf("<")) } else { _t += _p + ">" }
    }
    let _plain = _t.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\\"").replace("&#39;", "'").replace("&amp;", "&")
    let _even = _plain.replace("\\t", " ").replace("\\n", " ").replace("\\u000c", " ").replace("\\r", " ")
    return _even.split(" ").filter(_w => _w != "").join(" ")
}`,
  },
  /** HTML by its author's word. Only the JavaScript can tell an island or an image in it from one of the page. */
  js_raw: {
    code: `private fn js_raw(_t: Text) -> Result<Text> {
    if _t.contains("<fyrqo-i") || _t.contains("</fyrqo-i") { return Err("\\u0004") }
    return Ok(_t)
}`,
  },
  /** The same where `security.report` looks for scripts: the JavaScript reports one that the build does not know. */
  js_raw_script: {
    code: `private fn js_raw_script(_t: Text) -> Result<Text> {
    if _t.asciiLower().contains("<script") { return Err("\\u0004") }
    return Ok(_t)
}`,
  },
  /** `encodeURIComponent(text)` */
  js_uri: {
    code: `private fn js_uri(_t: Text) -> Text {
    let _d = _t.asBytes()
    let _hex = "0123456789ABCDEF".asBytes()
    var _out = bytes(_d.len * 3)
    var _n = 0
    for _c in _d {
        if (_c >= 97 && _c <= 122) || (_c >= 65 && _c <= 90) || (_c >= 48 && _c <= 57) || _c == 45 || _c == 95 || _c == 46 || _c == 33 || _c == 126 || (_c >= 39 && _c <= 42) {
            _out[_n] = _c
            _n += 1
        } else {
            _out[_n] = 37
            _out[_n + 1] = _hex[_c / 16]
            _out[_n + 2] = _hex[_c % 16]
            _n += 3
        }
    }
    return lossyText(_out.take(_n))
}`,
  },
  /** `text.length` */
  js_length: {
    code: `private fn js_length(_t: Text) -> Int {
    let _d = _t.asBytes()
    var _i = 0
    while _i + 8 <= _d.len {
        if bitAnd(_d.intAt(_i), ${BEYOND_ASCII}) != 0 { return utf16Length(_t) }
        _i += 8
    }
    while _i < _d.len {
        if _d[_i] >= 128 { return utf16Length(_t) }
        _i += 1
    }
    return _i
}`,
    uses: 'utf16',
  },
  /** A text whose positions are asked for. `list`: all its units, or none where they are its bytes. */
  js_units: {
    code: `record JsUnits { text: Text, size: Int, list: List<Int> }

private fn js_units(_t: Text) -> JsUnits {
    let _size = js_length(_t)
    return JsUnits { text: _t, size: _size, list: if _size == _t.len { emptyList<Int>() } else { utf16Units(_t) } }
}`,
    needs: ['js_length'],
    uses: 'utf16',
  },
  /** The same for a text that is known to have only ASCII. */
  js_plain: {
    code: `private fn js_plain(_t: Text) -> JsUnits { return JsUnits { text: _t, size: _t.len, list: emptyList<Int>() } }`,
    needs: ['js_units'],
  },
  /** `text.slice(from, to)`. A half of a character is replaced, so this is for texts that have none. */
  js_part: {
    code: `private fn js_part(_u: JsUnits, _from: Float, _to: Float) -> Text {
    let _a = js_place(_from, _u.size)
    let _b = js_place(_to, _u.size)
    if _a >= _b { return "" }
    if _u.size == _u.text.len { return _u.text.slice(_a, _b) }
    return if _b - _a == _u.size { _u.text } else { utf16Text(_u.list.slice(_a, _b)) }
}`,
    needs: ['js_units', 'js_place'],
    uses: 'utf16',
  },
  /** The second half of a character. In a whole text, a cut before one goes through that character. */
  js_second: {
    code: `private fn js_second(_u: JsUnits, _i: Int) -> Bool {
    return _i < _u.list.len && _u.list[_i] >= 56320 && _u.list[_i] < 57344
}`,
    needs: ['js_units'],
  },
  /** `text.slice(from, to)`, or the error for what only JavaScript can do. */
  js_cut: {
    code: `private fn js_cut(_u: JsUnits, _from: Float, _to: Float) -> Result<Text> {
    let _a = js_place(_from, _u.size)
    let _b = js_place(_to, _u.size)
    if _a < _b && (js_second(_u, _a) || js_second(_u, _b)) { return Err("\\u0004") }
    return Ok(js_part(_u, _from, _to))
}`,
    needs: ['js_part', 'js_second', 'js_place'],
  },
  /** `text[i]`, where half of a character is replaced: for a text without any, and to compare with what is none. */
  js_seen: {
    code: `private fn js_seen(_u: JsUnits, _i: Int) -> Option<Text> {
    if _i < 0 || _i >= _u.size { return None }
    return Some(if _u.size == _u.text.len { _u.text.slice(_i, _i + 1) } else { utf16Text([_u.list[_i]]) })
}`,
    needs: ['js_units'],
    uses: 'utf16',
  },
  /** The unit of `text[i]`, and -1 where there is none. */
  js_unit: {
    code: `private fn js_unit(_u: JsUnits, _i: Int) -> Int {
    if _i < 0 || _i >= _u.size { return -1 }
    return if _u.size == _u.text.len { _u.text.asBytes()[_i] } else { _u.list[_i] }
}`,
    needs: ['js_units'],
  },
  /** `text[i]`, or the error for what only JavaScript can do. */
  js_letter: {
    code: `private fn js_letter(_u: JsUnits, _i: Int) -> Result<Option<Text>> {
    if _i >= 0 && _i < _u.list.len && _u.list[_i] >= 55296 && _u.list[_i] < 57344 { return Err("\\u0004") }
    return Ok(js_seen(_u, _i))
}`,
    needs: ['js_seen'],
  },
  /** A number as a position, and -1 for one that is none. */
  js_position: {
    code: `private fn js_position(_i: Float) -> Int {
    return if _i >= 0.0 && _i < 9007199254740992.0 && floor(_i) == _i { _i.toInt() } else { -1 }
}`,
  },
  /** A position from outside as one in a text of this size. */
  js_within: {
    code: `private fn js_within(_i: Float, _size: Int) -> Int {
    return if _i != _i { 0 } else { max(0.0, min(toFloat(_size), floor(_i))).toInt() }
}`,
  },
  /** Whether `_part` stands at this position. */
  js_stands: {
    code: `private fn js_stands(_u: JsUnits, _part: JsUnits, _at: Int) -> Bool {
    if _at < 0 || _at + _part.size > _u.size { return false }
    if _u.size == _u.text.len { return _u.text.slice(_at, _at + _part.size) == _part.text }
    let _plain = _part.text.asBytes()
    var _i = 0
    while _i < _part.size {
        let _unit = if _part.list.len == 0 { _plain[_i] } else { _part.list[_i] }
        if _u.list[_at + _i] != _unit { return false }
        _i += 1
    }
    return true
}`,
    needs: ['js_units'],
  },
  /** `text.indexOf(part, from)`: -1 when it is not there. */
  js_seek: {
    code: `private fn js_seek(_u: JsUnits, _t: Text, _from: Float) -> Int {
    var _at = js_within(_from, _u.size)
    if _t == "" { return _at }
    if _u.size == _u.text.len {
        let _found = _u.text.indexOf(_t, _at)
        return if _found == _u.size { -1 } else { _found }
    }
    let _part = js_units(_t)
    while _at + _part.size <= _u.size {
        if js_stands(_u, _part, _at) { return _at }
        _at += 1
    }
    return -1
}`,
    needs: ['js_units', 'js_within', 'js_stands'],
  },
  /** `text.lastIndexOf(part)` */
  js_seek_last: {
    code: `private fn js_seek_last(_u: JsUnits, _t: Text) -> Int {
    let _part = js_units(_t)
    var _at = _u.size - _part.size
    while _at >= 0 {
        if js_stands(_u, _part, _at) { return _at }
        _at -= 1
    }
    return -1
}`,
    needs: ['js_units', 'js_stands'],
  },
  /** `text.at(i)` */
  js_text_at: {
    code: `private fn js_text_at(_u: JsUnits, _i: Float) -> Result<Option<Text>> { return js_letter(_u, js_from_end(_i, _u.size)) }`,
    needs: ['js_letter', 'js_from_end'],
  },
  /** `text.charAt(i)` */
  js_char_at: {
    code: `private fn js_char_at(_u: JsUnits, _i: Float) -> Result<Text> {
    if _i <= -1.0 { return Ok("") }
    match js_text_at(_u, _i) {
        Ok(_one) { return Ok(_one.getOr("")) }
        Err(_reason) { return Err(_reason) }
    }
}`,
    needs: ['js_text_at'],
  },
  /** `text.substring(a, b)` */
  js_between: {
    code: `private fn js_between(_u: JsUnits, _a: Float, _b: Float) -> Result<Text> {
    let _x = js_within(_a, _u.size)
    let _y = js_within(_b, _u.size)
    return js_cut(_u, toFloat(min(_x, _y)), toFloat(max(_x, _y)))
}`,
    needs: ['js_cut', 'js_within'],
  },
  /** `text.startsWith(part, from)` */
  js_starts: {
    code: `private fn js_starts(_u: JsUnits, _t: Text, _from: Float) -> Bool {
    return js_stands(_u, js_units(_t), js_within(_from, _u.size))
}`,
    needs: ['js_units', 'js_within', 'js_stands'],
  },
  /** `text.endsWith(part, end)` */
  js_ends: {
    code: `private fn js_ends(_u: JsUnits, _t: Text, _end: Float) -> Bool {
    let _part = js_units(_t)
    return js_stands(_u, _part, js_within(_end, _u.size) - _part.size)
}`,
    needs: ['js_units', 'js_within', 'js_stands'],
  },
  /** At least as much as `padStart` and `padEnd` add, or nothing. */
  js_filled: {
    code: `private fn js_filled(_t: Text, _size: Int, _fill: JsUnits) -> JsUnits {
    let _missing = _size - js_length(_t)
    if _missing <= 0 || _fill.size == 0 { return js_units("") }
    return js_units(_fill.text.repeat(_missing / _fill.size + 1))
}`,
    needs: ['js_length', 'js_units'],
  },
  /** What `padStart` and `padEnd` add, of a text with ASCII alone. */
  js_padding: {
    code: `private fn js_padding(_t: Text, _size: Int, _fill: JsUnits) -> Text {
    return js_part(js_filled(_t, _size, _fill), 0.0, toFloat(max(0, _size - js_length(_t))))
}`,
    needs: ['js_filled', 'js_part'],
  },
  /** The same of any text. */
  js_padding_cut: {
    code: `private fn js_padding_cut(_t: Text, _size: Int, _fill: JsUnits) -> Result<Text> {
    return js_cut(js_filled(_t, _size, _fill), 0.0, toFloat(max(0, _size - js_length(_t))))
}`,
    needs: ['js_filled', 'js_cut'],
  },
  /** The order of two texts: below, at or above 0. */
  js_order: {
    code: `private fn js_order(_a: Text, _b: Text) -> Int { return utf16Compare(_a, _b) }`,
    uses: 'utf16',
  },
  /** `text.split(by)`. Without a text to divide it at it gives the units, and Duoryn has no half of a character. */
  js_split: {
    code: `private fn js_split(_t: Text, _by: Text) -> Result<List<Text>> {
    if _by != "" { return Ok(_t.split(_by)) }
    let _all = _t.chars()
    if _all.any(_c => _c.asBytes().len > 3) { return Err("\\u0004") }
    return Ok(_all)
}`,
  },
  /** The second argument of `split`. */
  js_limited: {
    code: `private fn js_limited(_all: List<Text>, _n: Float) -> List<Text> {
    if _n != _n || abs(_n) >= 9007199254740992.0 { return emptyList<Text>() }
    let _most = bitAnd(toInt(_n), 4294967295)
    return if _most < _all.len { _all.slice(0, _most) } else { _all }
}`,
  },
  /** What an engine says of a name that only a browser has. */
  js_absent: {
    code: 'private fn js_absent(_name: Text) -> Result<Bool> { return Err(_name + " is not defined") }',
  },
  /** `texts.sort()` */
  js_sorted: {
    code: `private fn js_sorted(_xs: List<Text>) -> List<Text> { return _xs.sortedBy(_x => utf16Key(_x)) }`,
    uses: 'utf16',
  },
} as const
