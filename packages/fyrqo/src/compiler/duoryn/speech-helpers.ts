/** Functions in Duoryn for messages: what `i18n/message.ts` does with those that the build has taken apart. */

export const SPEECH_HELPERS = {
  /** A piece of a message: a text, and what follows it. */
  js_said: { code: 'record JsSaid { text: Text, next: Int }' },
  /** The pieces of a message from one text: `12:text`, with what follows it in front. */
  js_pieces: {
    code: `private fn js_pieces(_all: Text) -> List<JsSaid> {
    var _out = emptyList<JsSaid>()
    for _one in _all.split("\\u0003") {
        let _at = _one.indexOf(":")
        _out.push(JsSaid { text: _one.slice(_at + 1), next: parseInt(_one.slice(0, _at)).getOr(-1) })
    }
    return _out
}`,
    needs: ['js_said'],
  },
  js_pieces_by: {
    code: `private fn js_pieces_by(_all: Text) -> List<List<JsSaid>> { return _all.split("\\u0001").map(_one => js_pieces(_one)) }`,
    needs: ['js_pieces'],
  },
  js_forms_by: {
    code: `private fn js_forms_by(_all: Text) -> List<List<List<JsSaid>>> { return _all.split("\\u0001").map(_forms => _forms.split("\\u0002").map(_one => js_pieces(_one))) }`,
    needs: ['js_pieces'],
  },
  /** A message with the values of its slots. */
  js_say: {
    code: `private fn js_say(_all: List<JsSaid>, _slots: List<Text>) -> Text {
    var _out = ""
    for _one in _all {
        _out += _one.text
        if _one.next >= 0 { _out += _slots[_one.next] }
    }
    return _out
}`,
    needs: ['js_said'],
  },
  /** The place of the form that a number takes. All that are no whole numbers take the last one, `other`. */
  js_plural_of: {
    code: `private fn js_plural_of(_rule: Bytes, _n: Float) -> Int {
    let _size = abs(_n)
    if _size < 9007199254740992.0 {
        let _i = toInt(_size)
        if toFloat(_i) == _size { return _rule[if _i < 1000 { _i } else { if _i % 1000000 == 0 { 2000 } else { 1000 + _i % 1000 } }] - 48 }
    }
    return _rule[2001] - 48
}`,
  },
  /** Texts by the number of their message: `1 2 3`, and for each the texts of all languages. */
  js_texts_by: {
    code: `private fn js_texts_by(_ids: Text, _all: Text) -> Map<Int, List<Text>> {
    var _out = emptyMap<Int, List<Text>>()
    if _ids == "" { return _out }
    let _rows = _all.split("\\u0002")
    let _numbers = _ids.split(" ")
    for _i in 0.._numbers.len { _out[parseInt(_numbers[_i]).getOr(-1)] = _rows[_i].split("\\u0001") }
    return _out
}`,
  },
  js_places_by: {
    code: `private fn js_places_by(_names: List<Text>, _all: Text) -> Map<Text, Int> {
    var _out = emptyMap<Text, Int>()
    if _all == "" { return _out }
    let _numbers = _all.split(" ")
    for _i in 0.._names.len { _out[_names[_i]] = parseInt(_numbers[_i]).getOr(-1) }
    return _out
}`,
  },
  js_lists_by: {
    code: `private fn js_lists_by(_names: List<Text>, _all: Text) -> Map<Text, List<Text>> {
    var _out = emptyMap<Text, List<Text>>()
    let _rows = _all.split("\\u0002")
    for _i in 0.._names.len { _out[_names[_i]] = _rows[_i].split("\\u0001") }
    return _out
}`,
  },
  js_names_by: {
    code: `private fn js_names_by(_names: List<Text>, _all: List<Text>) -> Map<Text, Text> {
    var _out = emptyMap<Text, Text>()
    for _i in 0.._names.len { _out[_names[_i]] = _all[_i] }
    return _out
}`,
  },
  /** `resolveMessage(value)`: only JavaScript knows a number that no `message()` of the app has. */
  js_resolved: {
    code: `private fn js_resolved(_all: Map<Int, List<Text>>, _keys: Map<Text, Int>, _id: Option<Float>, _key: Text, _source: Text, _in: Int) -> Result<Text> {
    let _at = match _id { Some(_n) { toInt(_n) } None { _keys.getOr(_key, -1) } }
    match _all.get(_at) { Some(_texts) { return Ok(_texts[_in]) } None { } }
    if _id.isSome() { return Err("\\u0004") }
    let _data = _source.asBytes()
    var _out = bytes(0)
    var _i = 0
    while _i < _data.len {
        if _data[_i] == 60 || _data[_i] == 123 { return Err("\\u0004") }
        if _data[_i] == 92 && _i + 1 < _data.len { _i += 1 }
        _out += _data.slice(_i, _i + 1)
        _i += 1
    }
    return tryText(_out)
}`,
  },
  /** A text of a `head`, which is looked up as it is. */
  js_in_head: {
    code: `private fn js_in_head(_all: Map<Text, List<Text>>, _t: Text, _in: Int) -> Text {
    return match _all.get(_t) { Some(_texts) { _texts[_in] } None { _t } }
}`,
  },
  /** `escapeMessage(text)` */
  js_escaped: {
    code: `private fn js_escaped(_t: Text) -> Text { return _t.replace("\\\\", "\\\\\\\\").replace("{", "\\\\{").replace("<", "\\\\<") }`,
  },
} as const
