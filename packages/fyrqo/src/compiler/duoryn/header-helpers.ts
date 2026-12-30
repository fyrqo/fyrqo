/** `Headers` that the code makes: see `headers.ts`. */

export const HEADER_HELPERS = {
  /** What is no name of a header is an error in JavaScript. */
  js_header_name: {
    code: `private fn js_header_name(_t: Text) -> Result<Text> {
    if _t == "" { return Err("\\u0004") }
    for _c in _t.asBytes() {
        let _letter = (_c >= 97 && _c <= 122) || (_c >= 65 && _c <= 90) || (_c >= 48 && _c <= 57)
        if !_letter && ![33, 35, 36, 37, 38, 39, 42, 43, 45, 46, 94, 95, 96, 124, 126].contains(_c) { return Err("\\u0004") }
    }
    return Ok(_t.asciiLower())
}`,
  },
  /** Without the blanks around it. What is more than ASCII is for the JavaScript, which has an error for most of it. */
  js_header_value: {
    code: `private fn js_header_value(_t: Text) -> Result<Text> {
    let _b = _t.asBytes()
    var _from = 0
    var _to = _b.len
    for _i in 0.._b.len { if (_b[_i] < 32 && _b[_i] != 9) || _b[_i] > 126 { return Err("\\u0004") } }
    while _from < _to && (_b[_from] == 32 || _b[_from] == 9) { _from += 1 }
    while _to > _from && (_b[_to - 1] == 32 || _b[_to - 1] == 9) { _to -= 1 }
    return Ok(lossyText(_b.slice(_from, _to)))
}`,
  },
  js_headers: {
    code: `private fn js_headers(_all: List<List<Text>>) -> Result<List<List<Text>>> {
    var _out = emptyList<List<Text>>()
    for _one in _all { _out.push([js_header_name(_one[0])?, js_header_value(_one[1])?]) }
    return Ok(_out)
}`,
    needs: ['js_header_name', 'js_header_value'],
  },
  /** All values of the name, with a comma between them. */
  js_header_get: {
    code: `private fn js_header_get(_all: List<List<Text>>, _name: Text) -> Option<Text> {
    let _own = _all.filter(_one => _one[0] == _name).map(_one => _one[1])
    return if _own.len == 0 { None<Text>() } else { Some(_own.join(", ")) }
}`,
  },
  /** By name. Each cookie stands alone. */
  js_header_list: {
    code: `private fn js_header_list(_all: List<List<Text>>) -> List<List<Text>> {
    var _out = emptyList<List<Text>>()
    for _one in _all.sortedBy(_one => _one[0]) {
        if _out.len > 0 && _one[0] != "set-cookie" && _out[_out.len - 1][0] == _one[0] {
            let _before = _out[_out.len - 1][1]
            _out[_out.len - 1] = [_one[0], _before + ", " + _one[1]]
        } else { _out.push(_one) }
    }
    return _out
}`,
  },
  /** The headers of an answer, but for those that only the JavaScript sends. */
  js_headers_sent: {
    code: `private fn js_headers_sent(_all: List<List<Text>>, _others: List<Text>, _pages: Bool) -> Result<List<List<Text>>> {
    for _one in _all {
        if _others.contains(_one[0]) { return Err("\\u0004") }
        if _pages && _one[0] == "content-type" && _one[1].asciiLower().startsWith("text/html") { return Err("\\u0004") }
    }
    return Ok(js_header_list(_all))
}`,
    needs: ['js_header_list'],
  },
} as const
