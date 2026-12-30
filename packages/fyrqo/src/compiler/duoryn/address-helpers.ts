/**
 * Addresses and `URLSearchParams` in Duoryn. A query is a list of names and values as they were added, each pair a list
 * of two texts.
 */

/** The code of `_c` as `%C3`, put into `_out` at `_n`. */
const WRITTEN = `            let _high = _c / 16
            let _low = _c % 16
            _out[_n] = 37
            _out[_n + 1] = if _high < 10 { 48 + _high } else { 55 + _high }
            _out[_n + 2] = if _low < 10 { 48 + _low } else { 55 + _low }
            _n += 3`

export const ADDRESS_HELPERS = {
  /** Brings the type. `search` and `hash` have their mark, also when nothing is behind it. */
  js_address: {
    code: `record JsAddress { origin: Text, path: Text, search: Text, hash: Text }

private fn js_address(_x: JsAddress) -> JsAddress { return _x }`,
  },
  js_address_text: {
    code: `private fn js_address_text(_x: JsAddress) -> Text { return _x.origin + _x.path + _x.search + _x.hash }`,
    needs: ['js_address'],
  },
  js_address_mark: {
    code: `private fn js_address_mark(_t: Text) -> Text { return if _t.len == 1 { "" } else { _t } }`,
  },
  js_address_protocol: {
    code: `private fn js_address_protocol(_t: Text) -> Text { return _t.slice(0, _t.indexOf("//")) }`,
  },
  js_address_host: {
    code: `private fn js_address_host(_t: Text) -> Text { return _t.slice(_t.indexOf("//") + 2) }`,
  },
  js_address_hostname: {
    code: `private fn js_address_hostname(_t: Text) -> Text { return js_address_host(_t).split(":")[0] }`,
    needs: ['js_address_host'],
  },
  js_address_port: {
    code: `private fn js_address_port(_t: Text) -> Text {
    let _parts = js_address_host(_t).split(":")
    return if _parts.len > 1 { _parts[1] } else { "" }
}`,
    needs: ['js_address_host'],
  },
  /**
   * `new URL(text, base)` for the common addresses of a server. What is anything else, or none at all, is for JavaScript:
   * other schemes, names and passwords, hosts that are not plain ASCII, and marks that engines do not agree on.
   */
  js_address_read: {
    code: `private fn js_address_read(_given: Text, _base: Option<JsAddress>) -> Result<JsAddress> {
    let _t = js_address_plain(_given)?
    let _cut = _t.indexOf("#")
    let _hash = if _cut < _t.len { js_address_hash(_t.slice(_cut))? } else { "" }
    let _front = _t.slice(0, _cut)
    let _ask = _front.indexOf("?")
    let _search = if _ask < _front.len { js_address_search(_front.slice(_ask))? } else { "" }
    let _path = _front.slice(0, _ask)
    let _start = asciiLower(_path)
    if _start.startsWith("https://") { return js_address_whole("https:", _path.slice(8), _search, _hash) }
    if _start.startsWith("http://") { return js_address_whole("http:", _path.slice(7), _search, _hash) }
    if _path.indexOf(":") < _path.indexOf("/") { return Err("\\u0004") }
    match _base {
        None { return Err("\\u0004") }
        Some(_on) {
            if _path.startsWith("//") { return js_address_whole(_on.origin.slice(0, _on.origin.indexOf("//")), _path.slice(2), _search, _hash) }
            if _path == "" {
                return Ok(JsAddress { origin: _on.origin, path: _on.path, search: if _ask < _front.len { _search } else { _on.search }, hash: _hash })
            }
            let _parts = _on.path.split("/")
            let _all = if _path.startsWith("/") { _path } else { _parts.slice(0, _parts.len - 1).join("/") + "/" + _path }
            return Ok(JsAddress { origin: _on.origin, path: js_address_path(_all)?, search: _search, hash: _hash })
        }
    }
}

private fn js_address_whole(_scheme: Text, _rest: Text, _search: Text, _hash: Text) -> Result<JsAddress> {
    let _end = _rest.indexOf("/")
    let _host = js_address_site(_scheme, asciiLower(_rest.slice(0, _end)))?
    let _path = if _end < _rest.len { js_address_path(_rest.slice(_end))? } else { "/" }
    return Ok(JsAddress { origin: _scheme + "//" + _host, path: _path, search: _search, hash: _hash })
}

private fn js_address_site(_scheme: Text, _t: Text) -> Result<Text> {
    let _parts = _t.split(":")
    let _name = _parts[0]
    if _parts.len > 2 || _name == "" { return Err("\\u0004") }
    for _c in _name.asBytes() {
        if !((_c >= 97 && _c <= 122) || (_c >= 48 && _c <= 57) || _c == 45 || _c == 46 || _c == 95) { return Err("\\u0004") }
    }
    let _labels = _name.split(".")
    if _labels.any(_l => _l.startsWith("xn--")) { return Err("\\u0004") }
    let _last = if _labels[_labels.len - 1] == "" && _labels.len > 1 { _labels[_labels.len - 2] } else { _labels[_labels.len - 1] }
    let _isPlace = _labels.len == 4 && _labels.all(_l => _l == intText(parseInt(_l).getOr(-1)) && parseInt(_l).getOr(256) < 256)
    if _last != "" && _last.asBytes()[0] >= 48 && _last.asBytes()[0] <= 57 && !_isPlace { return Err("\\u0004") }
    if _parts.len == 1 || _parts[1] == "" { return Ok(_name) }
    let _port = parseInt(_parts[1]).getOr(-1)
    if !js_address_digits(_parts[1]) || _port < 0 || _port > 65535 { return Err("\\u0004") }
    return Ok(if _port == (if _scheme == "https:" { 443 } else { 80 }) { _name } else { _name + ":" + intText(_port) })
}

private fn js_address_digits(_t: Text) -> Bool {
    for _c in _t.asBytes() { if _c < 48 || _c > 57 { return false } }
    return true
}

private fn js_address_plain(_given: Text) -> Result<Text> {
    let _b = _given.asBytes()
    var _from = 0
    var _to = _b.len
    while _from < _to && _b[_from] <= 32 { _from += 1 }
    while _to > _from && _b[_to - 1] <= 32 { _to -= 1 }
    return Ok(_given.slice(_from, _to))
}`,
    needs: ['js_address', 'js_address_path', 'js_address_search', 'js_address_hash'],
  },
  js_address_written: {
    code: `private fn js_address_written(_t: Text, _marks: Text) -> Result<Text> {
    let _b = _t.asBytes()
    let _size = _b.len
    let _all = _marks.asBytes()
    var _out = bytes(_size * 3)
    var _n = 0
    for _c in _b {
        if _c == 9 || _c == 10 || _c == 13 || _c == 92 || _c == 94 { return Err("\\u0004") }
        if _c <= 32 || _c >= 127 || js_address_among(_all, _c) {
${WRITTEN}
        } else {
            _out[_n] = _c
            _n += 1
        }
    }
    return Ok(lossyText(_out.take(_n)))
}

private fn js_address_among(_all: Bytes, _c: Int) -> Bool {
    for _one in _all { if _one == _c { return true } }
    return false
}`,
  },
  js_address_search: {
    code: `private fn js_address_search(_t: Text) -> Result<Text> {
    if _t == "" { return Ok("") }
    return Ok("?" + js_address_written(if _t.startsWith("?") { _t.slice(1) } else { _t }, "\\"#<>'")?)
}`,
    needs: ['js_address_written'],
  },
  js_address_hash: {
    code: `private fn js_address_hash(_t: Text) -> Result<Text> {
    if _t == "" { return Ok("") }
    return Ok("#" + js_address_written(if _t.startsWith("#") { _t.slice(1) } else { _t }, "\\"<>\`")?)
}`,
    needs: ['js_address_written'],
  },
  js_address_path: {
    code: `private fn js_address_path(_t: Text) -> Result<Text> {
    let _all = js_address_written(if _t.startsWith("/") { _t.slice(1) } else { _t }, "\\"#<>?\`{}")?
    if !_all.contains(".") && !_all.contains("%2") { return Ok("/" + _all) }
    let _parts = _all.split("/")
    var _out = emptyList<Text>()
    for _i in 0.._parts.len {
        let _name = asciiLower(_parts[_i]).replace("%2e", ".")
        let _isLast = _i == _parts.len - 1
        if _name == ".." {
            if _out.len > 0 { _out = _out.slice(0, _out.len - 1) }
            if _isLast { _out.push("") }
        } else if _name == "." {
            if _isLast { _out.push("") }
        } else { _out.push(_parts[_i]) }
    }
    return Ok("/" + _out.join("/"))
}`,
    needs: ['js_address_written'],
  },
  /** What a query says, as a browser reads it: a wrong `%` stays, and `+` is a space. */
  js_query: {
    code: `private fn js_query(_t: Text) -> List<List<Text>> {
    let _all = if _t.startsWith("?") { _t.slice(1) } else { _t }
    var _out = emptyList<List<Text>>()
    for _part in _all.split("&") {
        if _part == "" { continue }
        let _at = _part.indexOf("=")
        let _value = if _at < _part.len { _part.slice(_at + 1) } else { "" }
        _out.push([js_query_read(_part.slice(0, _at)), js_query_read(_value)])
    }
    return _out
}

private fn js_query_read(_t: Text) -> Text {
    if !_t.contains("%") { return _t.replace("+", " ") }
    let _b = _t.asBytes()
    var _out = bytes(_b.len)
    var _n = 0
    var _i = 0
    while _i < _b.len {
        let _high = if _b[_i] == 37 && _i + 2 < _b.len { js_hex(_b[_i + 1]) } else { -1 }
        let _low = if _high >= 0 { js_hex(_b[_i + 2]) } else { -1 }
        if _low >= 0 {
            _out[_n] = _high * 16 + _low
            _i += 3
        } else {
            _out[_n] = if _b[_i] == 43 { 32 } else { _b[_i] }
            _i += 1
        }
        _n += 1
    }
    return lossyText(_out.take(_n))
}`,
    needs: ['js_uri_read'],
  },
  js_query_text: {
    code: `private fn js_query_text(_all: List<List<Text>>) -> Text {
    return _all.map(_one => js_query_part(_one[0]) + "=" + js_query_part(_one[1])).join("&")
}

private fn js_query_part(_t: Text) -> Text {
    let _b = _t.asBytes()
    let _size = _b.len
    var _out = bytes(_size * 3)
    var _n = 0
    for _c in _b {
        let _stays = (_c >= 97 && _c <= 122) || (_c >= 65 && _c <= 90) || (_c >= 48 && _c <= 57) || _c == 42 || _c == 45 || _c == 46 || _c == 95
        if _stays || _c == 32 {
            _out[_n] = if _stays { _c } else { 43 }
            _n += 1
        } else {
${WRITTEN}
        }
    }
    return lossyText(_out.take(_n))
}`,
  },
  js_query_get: {
    code: `private fn js_query_get(_all: List<List<Text>>, _name: Text) -> Option<Text> {
    match _all.find(_one => _one[0] == _name) { Some(_one) { return Some(_one[1]) } None { return None } }
}`,
  },
  /** `params.set(name, value)`: the first of that name gets the value, and the others go. */
  js_query_set: {
    code: `private fn js_query_set(_all: List<List<Text>>, _name: Text, _value: Text) -> List<List<Text>> {
    var _out = emptyList<List<Text>>()
    var _done = false
    for _one in _all {
        if _one[0] != _name { _out.push(_one) } else if !_done {
            _out.push([_name, _value])
            _done = true
        }
    }
    if !_done { _out.push([_name, _value]) }
    return _out
}`,
  },
  /** What the headers `content-type` and `link` of an answer with a part of a list are, the latter when there is a next part. */
  js_next_page: {
    code: `private fn js_next_page(_url: JsAddress, _cursor: Option<Text>, _limit: Float, _count: Int, _type: Text) -> Result<List<Text>> {
    if _limit != floor(_limit) || _limit < 1.0 || _limit > 9007199254740991.0 || toFloat(_count) > _limit { return Err("\\u0004") }
    let _next = match _cursor { Some(_one) { _one } None { return Ok([_type]) } }
    let _all = js_query_set(js_query_set(js_query(_url.search), "cursor", _next), "limit", js_number(_limit))
    var _path = _url.path
    while _path.startsWith("/") { _path = _path.slice(1) }
    return Ok([_type, "</" + _path + "?" + js_query_text(_all) + ">; rel=\\"next\\""])
}`,
    needs: ['js_address', 'js_query', 'js_query_set', 'js_query_text', 'js_number'],
  },
  /** `encodeURI(text)` */
  js_uri_whole: {
    code: `private fn js_uri_whole(_t: Text) -> Text {
    let _b = _t.asBytes()
    let _size = _b.len
    var _out = bytes(_size * 3)
    var _n = 0
    for _c in _b {
        if (_c >= 97 && _c <= 122) || (_c >= 63 && _c <= 90) || (_c >= 38 && _c <= 59) || _c == 33 || _c == 35 || _c == 36 || _c == 61 || _c == 95 || _c == 126 {
            _out[_n] = _c
            _n += 1
        } else {
${WRITTEN}
        }
    }
    return lossyText(_out.take(_n))
}`,
  },
  /** `decodeURI(text)`: what has a meaning in an address stays as it is written. */
  js_uri_unread: {
    code: `private fn js_uri_unread(_t: Text) -> Result<Text> {
    let _parts = _t.split("%")
    var _kept = _parts[0]
    for _i in 1.._parts.len {
        let _part = _parts[_i]
        let _code = if _part.len >= 2 { asciiUpper(_part.slice(0, 2)) } else { "" }
        let _stays = ["23", "24", "26", "2B", "2C", "2F", "3A", "3B", "3D", "3F", "40"].contains(_code)
        _kept += if _stays { "%25" + _part } else { "%" + _part }
    }
    return js_uri_read(_kept)
}`,
    needs: ['js_uri_read'],
  },
} as const
