/** Regular expressions with what JavaScript gives, on the standard module `pattern`. */
import { HALF } from './errors.ts'
import { ENDPOINT_NEEDS, text } from './names.ts'

const uses = 'pattern'

/** Functions of the generated code, by their name. */
export const PATTERN_HELPERS = {
  js_matches: {
    code: `private fn js_matches(_p: Pattern, _t: Text) -> Bool { return matches(_p, _t) }`,
    uses,
  },
  /** A text without a character that is two in JavaScript, whose halves an expression can tell apart (`HALF`). */
  js_halves: {
    code: `private fn js_halves(_t: Text) -> Result<Text> {
    for _b in _t.asBytes() { if _b >= 240 { return Err(${text(HALF)}) } }
    return Ok(_t)
}`,
  },
  js_groups: {
    code: `private fn js_groups(_p: Pattern, _t: Text) -> Option<List<Text>> {
    match firstMatch(_p, _t) { Some(_m) { return Some(_m.groups) } None { return None } }
}`,
    uses,
  },
  /** The group `_i`, which is one that a match can be without and that finds no empty text. */
  js_group_at: {
    code: `private fn js_group_at(_all: List<Text>, _i: Int) -> Option<Text> {
    let _x = _all[_i]
    return if _x == "" { None } else { Some(_x) }
}`,
  },
  js_all: {
    code: `private fn js_all(_p: Pattern, _t: Text) -> List<List<Text>> { return allMatches(_p, _t).map(_m => _m.groups) }`,
    uses,
  },
  js_found: {
    code: `private fn js_found(_p: Pattern, _t: Text) -> Option<List<Text>> {
    let _all = allMatches(_p, _t)
    return if _all.len == 0 { None } else { Some(_all.map(_m => _m.groups[0])) }
}`,
    uses,
  },
  js_parts: {
    code: `private fn js_parts(_p: Pattern, _t: Text) -> List<Text> { return splitMatches(_p, _t) }`,
    uses,
  },
  /** `_made`, unless the text `_new` has a `$`, which stands for what was found in JavaScript (`HALF`). */
  js_given: {
    code: `private fn js_given(_new: Text, _made: Text) -> Result<Text> { return if _new.contains("$") { Err(${text(HALF)}) } else { Ok(_made) } }`,
  },
  js_replaced: {
    code: `private fn js_replaced(_p: Pattern, _t: Text, _new: Text, _all: Bool) -> Text {
    if _all { return replaceMatches(_p, _t, _new) }
    match firstMatch(_p, _t) {
        Some(_m) { return _t.slice(0, _m.start) + _new + _t.slice(_m.end, _t.len) }
        None { return _t }
    }
}`,
    uses,
  },
  /** The function may do what every function that is a value may. */
  js_changed: {
    code: `private fn js_changed(_p: Pattern, _t: Text, _new: fn(Text) -> Result<Text> uses ${ENDPOINT_NEEDS}, _all: Bool) -> Result<Text> uses ${ENDPOINT_NEEDS} {
    var _out = ""
    var _kept = 0
    var _places = emptyList<PatternMatch>()
    if _all { _places = allMatches(_p, _t) } else { match firstMatch(_p, _t) { Some(_m) { _places.push(_m) } None { return Ok(_t) } } }
    for _m in _places {
        _out = _out + _t.slice(_kept, _m.start) + _new(_m.groups[0])?
        _kept = _m.end
    }
    return Ok(_out + _t.slice(_kept, _t.len))
}`,
    uses,
  },
  /** The function gets the match with all of its groups. */
  js_changed_by: {
    code: `private fn js_changed_by(_p: Pattern, _t: Text, _new: fn(List<Text>) -> Result<Text> uses ${ENDPOINT_NEEDS}, _all: Bool) -> Result<Text> uses ${ENDPOINT_NEEDS} {
    var _out = ""
    var _kept = 0
    var _places = emptyList<PatternMatch>()
    if _all { _places = allMatches(_p, _t) } else { match firstMatch(_p, _t) { Some(_m) { _places.push(_m) } None { return Ok(_t) } } }
    for _m in _places {
        _out = _out + _t.slice(_kept, _m.start) + _new(_m.groups)?
        _kept = _m.end
    }
    return Ok(_out + _t.slice(_kept, _t.len))
}`,
    uses,
  },
} as const
