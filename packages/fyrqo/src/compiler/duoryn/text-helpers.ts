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
  /** What texts are ordered by. */
  js_text_key: {
    code: `private fn js_text_key(_t: Text) -> Text { return utf16Key(_t) }`,
    uses: 'utf16',
  },
  /** `text.charCodeAt(at)` */
  js_code_at: {
    code: `private fn js_code_at(_t: Text, _at: Float) -> Float {
    let _i = js_trunc(_at)
    if _i < 0.0 || _i >= toFloat(_t.len) { return 0.0 / 0.0 }
    let _unit = js_unit(js_units(_t), if _i != _i { 0 } else { toInt(_i) })
    return if _unit < 0 { 0.0 / 0.0 } else { toFloat(_unit) }
}`,
    needs: ['js_units', 'js_unit', 'js_trunc'],
  },
  /** `text.codePointAt(at)`: a character of two units as a whole at its first one. */
  js_point_at: {
    code: `private fn js_point_at(_t: Text, _at: Float) -> Option<Float> {
    let _one = js_code_at(_t, _at)
    if _one != _one { return None }
    if _one < 55296.0 || _one >= 56320.0 { return Some(_one) }
    let _two = js_code_at(_t, js_trunc(if _at != _at { 0.0 } else { _at }) + 1.0)
    return Some((_one - 55296.0) * 1024.0 + _two - 56320.0 + 65536.0)
}`,
    needs: ['js_code_at'],
  },
  /** `btoa(text)`. JavaScript throws where a character is more than a byte (`HALF`). */
  js_btoa: {
    code: `private fn js_btoa(_t: Text) -> Result<Text> {
    if js_length(_t) == _t.len { return Ok(base64(_t.asBytes())) }
    let _all = js_units(_t).list
    if _all.any(_unit => _unit > 255) { return Err("\\u0004") }
    var _out = bytes(_all.len)
    for _i in 0.._all.len { _out[_i] = _all[_i] }
    return Ok(base64(_out))
}`,
    needs: ['js_length', 'js_units'],
    uses: 'crypto',
  },
  /** `atob(text)`. What is no base64 throws in JavaScript, which also skips white space. */
  js_atob: {
    code: `private fn js_atob(_t: Text) -> Result<Text> {
    if _t.contains("-") || _t.contains("_") { return Err("\\u0004") }
    match fromBase64(_t) {
        Ok(_b) {
            for _c in _b { if _c > 127 { return Ok(js_latin(_b)) } }
            return Ok(lossyText(_b))
        }
        Err(_) { return Err("\\u0004") }
    }
}`,
    needs: ['js_latin'],
    uses: 'crypto',
  },
  /** A text with a character for each byte. */
  js_latin: {
    code: `private fn js_latin(_b: Bytes) -> Text {
    var _units = filledList(_b.len, 0)
    for _i in 0.._b.len { _units[_i] = _b[_i] }
    return utf16Text(_units)
}`,
    uses: 'utf16',
  },
  /** `text.normalize()`, which leaves ASCII as it is. Of all else only the JavaScript has the tables. */
  js_normal: {
    code: `private fn js_normal(_t: Text) -> Result<Text> {
    for _c in _t.asBytes() { if _c > 127 { return Err("\\u0004") } }
    return Ok(_t)
}`,
  },
  /**
   * A text without accents. For the letters of Europe and Vietnam, for Chinese and for most signs Duoryn has what
   * JavaScript gives, which `duoryn-letters.test.ts` compares for each. The other letters are for the JavaScript:
   * it takes those of Korean and Japanese apart.
   */
  js_without_marks: {
    code: `private fn js_without_marks(_t: Text) -> Result<Text> {
    if _t.isAscii() { return Ok(_t) }
    let _all = _t.asBytes()
    var _i = 0
    while _i < _all.len {
        let _first = _all[_i]
        let _size = if _first < 128 { 1 } else if _first < 224 { 2 } else if _first < 240 { 3 } else { 4 }
        var _c = if _size == 1 { _first } else { _first % if _size == 2 { 32 } else if _size == 3 { 16 } else { 8 } }
        for _k in 1.._size { _c = _c * 64 + _all[_i + _k] % 64 }
        _i += _size
        let _plain = (_c < 1425 && _c != 884 && _c != 894 && _c != 903 && (_c < 1155 || _c > 1161)) || (_c > 7679 && _c < 8400 && _c != 8126 && _c != 8175 && _c != 8189 && _c != 8192 && _c != 8193) || (_c > 8490 && _c < 9001) || (_c > 9002 && _c < 11503) || (_c > 11775 && _c < 12330) || (_c > 12542 && _c < 42607) || (_c > 125258 && _c < 194560)
        if !_plain { return Err("\\u0004") }
    }
    return Ok(plainLetters(_t))
}`,
    uses: 'unicode',
  },
  /** `String.fromCharCode(...units)`. One that is half a character has no text here. */
  js_from_units: {
    code: `private fn js_from_units(_all: List<Float>) -> Result<Text> {
    var _units = filledList(_all.len, 0)
    for _i in 0.._all.len {
        let _whole = _all[_i]
        if !(_whole >= 0.0 && _whole < 65536.0) { return Err("\\u0004") }
        let _unit = toInt(floor(_whole))
        if _unit >= 55296 && _unit <= 57343 { return Err("\\u0004") }
        _units[_i] = _unit
    }
    return Ok(utf16Text(_units))
}`,
    uses: 'utf16',
  },
  /** `decodeURIComponent(text)`. A wrong `%` and bytes that are no text throw in JavaScript. */
  js_uri_read: {
    code: `private fn js_uri_read(_t: Text) -> Result<Text> {
    if !_t.contains("%") { return Ok(_t) }
    let _b = _t.asBytes()
    var _out = bytes(_b.len)
    var _n = 0
    var _i = 0
    while _i < _b.len {
        if _b[_i] == 37 {
            let _high = if _i + 2 < _b.len { js_hex(_b[_i + 1]) } else { -1 }
            let _low = if _i + 2 < _b.len { js_hex(_b[_i + 2]) } else { -1 }
            if _high < 0 || _low < 0 { return Err("\\u0004") }
            _out[_n] = _high * 16 + _low
            _i += 3
        } else {
            _out[_n] = _b[_i]
            _i += 1
        }
        _n += 1
    }
    match tryText(_out.take(_n)) { Ok(_text) { return Ok(_text) } Err(_) { return Err("\\u0004") } }
}

private fn js_hex(_c: Int) -> Int {
    if _c >= 48 && _c <= 57 { return _c - 48 }
    if _c >= 65 && _c <= 70 { return _c - 55 }
    return if _c >= 97 && _c <= 102 { _c - 87 } else { -1 }
}`,
  },
  /** `JSON.stringify(value, null, by)` of what it is without `by`. */
  js_indented: {
    code: `private fn js_indented(_t: Text, _by: Text) -> Text {
    if _by == "" { return _t }
    let _b = _t.asBytes()
    var _parts = emptyList<Text>()
    var _from = 0
    var _depth = 0
    var _quoted = false
    var _i = 0
    while _i < _b.len {
        let _c = _b[_i]
        if _quoted {
            if _c == 92 { _i += 1 } else if _c == 34 { _quoted = false }
        } else if _c == 34 {
            _quoted = true
        } else if (_c == 123 || _c == 91) && _i + 1 < _b.len && (_b[_i + 1] == 125 || _b[_i + 1] == 93) {
            _i += 1
        } else if _c == 123 || _c == 91 || _c == 44 {
            if _c != 44 { _depth += 1 }
            _parts.push(_t.slice(_from, _i + 1) + "\\n" + _by.repeat(_depth))
            _from = _i + 1
        } else if _c == 125 || _c == 93 {
            _depth -= 1
            _parts.push(_t.slice(_from, _i) + "\\n" + _by.repeat(_depth))
            _from = _i
        } else if _c == 58 {
            _parts.push(_t.slice(_from, _i + 1) + " ")
            _from = _i + 1
        }
        _i += 1
    }
    return _parts.join("") + _t.slice(_from)
}`,
  },
} as const
