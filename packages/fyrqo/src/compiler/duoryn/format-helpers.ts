/** What `Intl` writes, by the shapes of `targets/formats.ts`. */

export const FORMAT_HELPERS = {
  /** `digits` as a whole number and one more. */
  js_one_more: {
    code: `private fn js_one_more(_t: Text) -> Text {
    let _d = _t.asBytes()
    var _i = _d.len
    while _i > 0 && _d[_i - 1] == 57 { _i -= 1 }
    let _zeros = "0".repeat(_d.len - _i)
    if _i == 0 { return "1" + _zeros }
    return _t.slice(0, _i - 1) + intText(_d[_i - 1] - 47) + _zeros
}`,
  },
  /** 0.`_digits` times ten to the power `_point` with `_places` digits behind the point, all of them in one text. */
  js_rounded: {
    code: `private fn js_rounded(_digits: Text, _point: Int, _places: Int) -> Text {
    let _keep = _point + _places
    if _keep < 0 { return "0".repeat(_places + 1) }
    let _has = _digits.len
    let _head = if _keep <= _has { _digits.slice(0, _keep) } else { _digits + "0".repeat(_keep - _has) }
    let _whole = if _head == "" { "0" } else { _head }
    let _up = _keep < _has && _digits.asBytes()[_keep] >= 53
    return (if _up { js_one_more(_whole) } else { _whole }).padStart(_places + 1, "0")
}`,
    needs: ['js_one_more'],
  },
  js_format_shape: {
    code: `record JsNumberStep { drop: Int, before: Text, after: Text, below: Text, behind: Text }

record JsNumberForm { point: Text, comma: Text, group: Int, last: Int, from: Int, digits: List<Text>, shift: Int, whole: Int, free: Bool, none: Text, endless: Text, under: Text, steps: List<JsNumberStep> }`,
  },
  js_format_step: {
    code: 'private fn js_format_step(_f: JsNumberForm, _size: Int) -> JsNumberStep { return _f.steps[min(max(_size, 1), _f.steps.len) - 1] }',
    needs: ['js_format_shape'],
  },
  /** The same number with other digits. */
  js_format_digits: {
    code: `private fn js_format_digits(_all: List<Text>, _t: Text) -> Text {
    if _all.len == 0 { return _t }
    var _out = ""
    let _b = _t.asBytes()
    for _i in 0.._b.len { _out += _all[_b[_i] - 48] }
    return _out
}`,
  },
  js_format_groups: {
    code: `private fn js_format_groups(_f: JsNumberForm, _t: Text) -> Text {
    if _f.from == 0 || _t.len < _f.from { return js_format_digits(_f.digits, _t) }
    let _rest = _t.len - _f.last
    var _i = (_rest - 1) % _f.group + 1
    var _out = js_format_digits(_f.digits, _t.slice(0, _i))
    while _i < _rest {
        _out += _f.comma + js_format_digits(_f.digits, _t.slice(_i, _i + _f.group))
        _i += _f.group
    }
    return _out + _f.comma + js_format_digits(_f.digits, _t.slice(_rest, _t.len))
}`,
    needs: ['js_format_digits', 'js_format_shape'],
  },
  /** `_t`: the number without its sign, as `String()` gives it. The build checks the same steps in `targets/formats.ts`. */
  js_format_text: {
    code: `private fn js_format_text(_f: JsNumberForm, _t: Text, _below: Bool, _least: Int, _most: Int) -> Text {
    let _e = _t.indexOf("e")
    let _power = if _e == _t.len { 0 } else { parseInt(_t.slice(_e + 1, _t.len).replace("+", "")).getOr(0) }
    let _plain = _t.slice(0, _e)
    let _all = _plain.replace(".", "")
    let _bytes = _all.asBytes()
    var _from = 0
    while _from < _bytes.len && _bytes[_from] == 48 { _from += 1 }
    let _digits = _all.slice(_from, _all.len)
    let _point = if _digits == "" { 1 } else { _plain.indexOf(".") + _power - _from + _f.shift }
    var _step = js_format_step(_f, _point)
    var _places = if _f.free { max(0, 2 - _point + _step.drop) } else { _most }
    var _one = js_rounded(_digits, _point - _step.drop, _places)
    if _one.len - _places > max(1, _point - _step.drop) {
        _step = js_format_step(_f, _point + 1)
        if _f.free { _places = max(0, 1 - _point + _step.drop) }
        _one = js_rounded(_digits, _point - _step.drop, _places)
    }
    let _whole = js_format_groups(_f, _one.slice(0, _one.len - _places).padStart(_f.whole, "0"))
    let _rest = _one.slice(_one.len - _places, _one.len)
    let _kept = _rest.asBytes()
    var _to = _kept.len
    while _to > _least && _kept[_to - 1] == 48 { _to -= 1 }
    let _number = _whole + (if _to > 0 { _f.point + js_format_digits(_f.digits, _rest.slice(0, _to)) } else { "" })
    return if _below { _step.below + _number + _step.behind } else { _step.before + _number + _step.after }
}`,
    needs: ['js_format_digits', 'js_format_groups', 'js_format_step', 'js_rounded'],
  },
  js_format_number: {
    code: `private fn js_format_number(_f: JsNumberForm, _x: Float, _least: Int, _most: Int) -> Text {
    if _x != _x { return _f.none }
    let _below = _x < 0.0 || (_x == 0.0 && 1.0 / _x < 0.0)
    if _x - _x != 0.0 { return if _below { _f.under } else { _f.endless } }
    return js_format_text(_f, js_number(abs(_x)), _below, _least, _most)
}`,
    needs: ['js_format_text', 'js_number'],
  },
  /** A bigint, as its digits. */
  js_format_big: {
    code: `private fn js_format_big(_f: JsNumberForm, _t: Text, _least: Int, _most: Int) -> Text {
    let _below = _t.startsWith("-")
    return js_format_text(_f, if _below { _t.slice(1, _t.len) } else { _t }, _below, _least, _most)
}`,
    needs: ['js_format_text'],
  },
  /** A date in UTC. The JavaScript has the error for one that is none, and the years of other calendars (`HALF`). */
  js_format_date: {
    code: `record JsDatePiece { before: Text, part: Int, names: List<Text> }

record JsDateForm { pieces: List<JsDatePiece>, tail: Text, digits: List<Text>, shift: Int, since: Int }

private fn js_format_date(_f: JsDateForm, _x: Float) -> Result<Text> {
    if _x != _x { return Err("\\u0004") }
    let _c = js_calendar(toInt(_x))
    if _c[0] < _f.since || _c[0] > 9999 { return Err("\\u0004") }
    var _out = ""
    for _p in _f.pieces {
        let _n = _c[_p.part]
        _out += _p.before
        if _p.names.len == 0 { _out += js_format_digits(_f.digits, intText(_n + _f.shift)) } else { _out += _p.names[if _p.part == 0 { _n % 100 } else { _n }] }
    }
    return Ok(_out + _f.tail)
}`,
    needs: ['js_calendar', 'js_format_digits'],
  },
  /** `_all`: each code with its name, after a line break. A code of another form is for the JavaScript (`HALF`). */
  js_format_name: {
    code: `private fn js_format_name(_all: Text, _letters: Int, _t: Text) -> Result<Text> {
    let _b = _t.asBytes()
    if _b.len != _letters { return Err("\\u0004") }
    for _i in 0.._b.len {
        let _c = _b[_i]
        if !((_c >= 65 && _c <= 90) || (_c >= 97 && _c <= 122)) { return Err("\\u0004") }
    }
    let _code = _t.upper()
    let _at = _all.indexOf("\\n" + _code)
    if _at == _all.len { return Ok(_code) }
    let _from = _at + 1 + _letters
    return Ok(_all.slice(_from, _all.indexOf("\\n", _from)))
}`,
  },
  /** A number of digits that an app works out. JavaScript has an error for one that can't be. */
  js_places: {
    code: `private fn js_places(_x: Float) -> Result<Int> {
    if _x >= 0.0 && _x <= 100.0 { return Ok(toInt(_x)) }
    return Err("\\u0004")
}`,
  },
  /** The same for `toFixed()`, which cuts it off and takes none for what is no number. */
  /** A status that is worked out: one of `_only` when there are some, and none of `_not`. */
  js_status: {
    code: `private fn js_status(_x: Float, _only: List<Int>, _not: List<Int>) -> Result<Int> {
    if !(_x >= 200.0 && _x <= 599.0) || floor(_x) != _x { return Err("\\u0004") }
    let _status = toInt(_x)
    return if _not.contains(_status) || (_only.len > 0 && !_only.contains(_status)) { Err("\\u0004") } else { Ok(_status) }
}`,
  },
  js_fixed_places: {
    code: `private fn js_fixed_places(_x: Float) -> Result<Int> {
    if _x != _x { return Ok(0) }
    if _x > -1.0 && _x < 101.0 { return Ok(toInt(_x)) }
    return Err("\\u0004")
}`,
  },
  js_most: {
    code: `private fn js_most(_least: Int, _most: Int) -> Result<Int> {
    if _least <= _most { return Ok(_most) }
    return Err("\\u0004")
}`,
  },
} as const
