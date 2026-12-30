/** `Date` in Duoryn: its milliseconds, which are no number where there is no such date. */

import { DUORYN_ZONE } from '#config/defaults-duoryn'

/** The largest distance from 1970 that a `Date` holds. */
const LAST = '8640000000000000.0'
/** Farther from 1970 (the years 1 to 9999 are what Duoryn knows of zones) only JavaScript goes on. */
const ZONED = '62000000000000.0'

export const DATE_HELPERS = {
  /** `new Date(ms)` */
  js_date: {
    code: `private fn js_date(_x: Float) -> Float { return if _x >= -${LAST} && _x <= ${LAST} { js_trunc(_x) + 0.0 } else { 0.0 / 0.0 } }`,
    needs: ['js_trunc'],
  },
  /** The days from 1970 to a day of the calendar, where a day past the end of its month is one of the next. */
  js_days: {
    code: `private fn js_days(_year: Int, _month: Int, _day: Int) -> Int {
    let _y = if _month <= 2 { _year - 1 } else { _year }
    let _era = js_down(_y, 400)
    let _of = _y - _era * 400
    let _m = if _month > 2 { _month - 3 } else { _month + 9 }
    return _era * 146097 + _of * 365 + _of / 4 - _of / 100 + (153 * _m + 2) / 5 + _day - 719469
}`,
    needs: ['js_down'],
  },
  /** `a / b`, rounded down also below 0. */
  js_down: {
    code: `private fn js_down(_a: Int, _b: Int) -> Int { return if _a >= 0 { _a / _b } else { -((_b - 1 - _a) / _b) } }`,
  },
  /** Year, month from 1, day, hours, minutes, seconds, milliseconds and the day of the week. */
  js_calendar: {
    code: `private fn js_calendar(_ms: Int) -> List<Int> {
    let _days = js_down(_ms, 86400000)
    let _rest = _ms - _days * 86400000
    let _z = _days + 719468
    let _era = js_down(_z, 146097)
    let _doe = _z - _era * 146097
    let _yoe = (_doe - _doe / 1460 + _doe / 36524 - _doe / 146096) / 365
    let _doy = _doe - (365 * _yoe + _yoe / 4 - _yoe / 100)
    let _mp = (5 * _doy + 2) / 153
    let _month = if _mp < 10 { _mp + 3 } else { _mp - 9 }
    let _year = _yoe + _era * 400 + (if _month <= 2 { 1 } else { 0 })
    return [_year, _month, _doy - (153 * _mp + 2) / 5 + 1, _rest / 3600000, _rest / 60000 % 60, _rest / 1000 % 60, _rest % 1000, _days + 4 - js_down(_days + 4, 7) * 7]
}`,
    needs: ['js_down'],
  },
  /** `date.getUTCDate()` and the like, by the place in the calendar. */
  js_date_part: {
    code: `private fn js_date_part(_x: Float, _at: Int) -> Float { return if _x != _x { _x } else { toFloat(js_calendar(toInt(_x))[_at]) } }`,
    needs: ['js_calendar'],
  },
  js_two: {
    code: `private fn js_two(_n: Int, _places: Int) -> Text { return intText(_n).padStart(_places, "0") }`,
  },
  /** `date.toISOString()`. The JavaScript throws where there is no such date (`HALF`). */
  js_date_text: {
    code: `private fn js_date_text(_x: Float) -> Result<Text> {
    if _x != _x { return Err("\\u0004") }
    let _c = js_calendar(toInt(_x))
    let _y = _c[0]
    let _year = if _y >= 0 && _y <= 9999 { js_two(_y, 4) } else if _y < 0 { "-" + js_two(-_y, 6) } else { "+" + js_two(_y, 6) }
    return Ok(_year + "-" + js_two(_c[1], 2) + "-" + js_two(_c[2], 2) + "T" + js_two(_c[3], 2) + ":" + js_two(_c[4], 2) + ":" + js_two(_c[5], 2) + "." + js_two(_c[6], 3) + "Z")
}`,
    needs: ['js_calendar', 'js_two'],
  },
  /** A date in JSON. */
  js_date_json: {
    code: `private fn js_date_json(_x: Float) -> Text {
    return match js_date_text(_x) { Ok(_t) { toJson(_t) } Err(_) { "null" } }
}`,
    needs: ['js_date_text'],
  },
  /** `Date.UTC(…)` */
  js_date_utc: {
    code: `private fn js_date_utc(_all: List<Float>) -> Float {
    for _x in _all { if _x - _x != 0.0 || js_size_of(_x) > 1000000000000000.0 { return 0.0 / 0.0 } }
    let _n = _all.map(_x => toInt(js_trunc(_x)))
    let _year = if _n[0] >= 0 && _n[0] <= 99 { 1900 + _n[0] } else { _n[0] }
    return js_date_made(_year, _n)
}

private fn js_date_made(_year: Int, _n: List<Int>) -> Float {
    let _month = _year * 12 + _n[1]
    if _month < -12000000 || _month > 12000000 { return 0.0 / 0.0 }
    let _y = js_down(_month, 12)
    let _days = toFloat(js_days(_y, _month - _y * 12 + 1, 1) + _n[2] - 1)
    let _time = toFloat(_n[3]) * 3600000.0 + toFloat(_n[4]) * 60000.0 + toFloat(_n[5]) * 1000.0 + toFloat(_n[6])
    return js_date(_days * 86400000.0 + _time)
}`,
    needs: ['js_size_of', 'js_date', 'js_days', 'js_down', 'js_trunc'],
  },
  js_size_of: {
    code: `private fn js_size_of(_x: Float) -> Float { return if _x < 0.0 { -_x } else { _x } }`,
  },
  /** The number of `_n` digits at `_at`, or -1. */
  js_date_digits: {
    code: `private fn js_date_digits(_b: Bytes, _at: Int, _n: Int) -> Int {
    if _at + _n > _b.len { return -1 }
    var _all = 0
    for _i in _at.._at + _n {
        if _b[_i] < 48 || _b[_i] > 57 { return -1 }
        _all = _all * 10 + _b[_i] - 48
    }
    return _all
}`,
  },
  js_byte: {
    code: `private fn js_byte(_b: Bytes, _at: Int, _what: Int) -> Bool { return _at < _b.len && _b[_at] == _what }`,
  },
  /**
   * `new Date(text)`. What the format of the language leaves open is JavaScript's to read (`HALF`): a time without an
   * offset is one of the server's own zone, and other texts are read by each engine its own way.
   */
  js_date_read: {
    code: `private fn js_date_read(_t: Text) -> Result<Float> {
    let _b = _t.asBytes()
    var _digit = false
    for _i in 0.._b.len { if _b[_i] >= 48 && _b[_i] <= 57 { _digit = true } }
    if !_digit { return Ok(0.0 / 0.0) }
    let _signed = js_byte(_b, 0, 43) || js_byte(_b, 0, 45)
    var _at = if _signed { 7 } else { 4 }
    var _year = if _signed { js_date_digits(_b, 1, 6) } else { js_date_digits(_b, 0, 4) }
    if _year < 0 { return Err("\\u0004") }
    if _year == 0 && js_byte(_b, 0, 45) { return Err("\\u0004") }
    if js_byte(_b, 0, 45) { _year = -_year }
    var _month = 1
    var _day = 1
    if js_byte(_b, _at, 45) {
        _month = js_date_digits(_b, _at + 1, 2)
        _at += 3
        if js_byte(_b, _at, 45) {
            _day = js_date_digits(_b, _at + 1, 2)
            _at += 3
        }
    }
    var _hour = 0
    var _minute = 0
    var _second = 0
    var _milli = 0
    var _off = 0
    var _zone = true
    var _odd = false
    if js_byte(_b, _at, 84) {
        _hour = js_date_digits(_b, _at + 1, 2)
        if !js_byte(_b, _at + 3, 58) { return Err("\\u0004") }
        _minute = js_date_digits(_b, _at + 4, 2)
        _at += 6
        if js_byte(_b, _at, 58) {
            _second = js_date_digits(_b, _at + 1, 2)
            _at += 3
            if js_byte(_b, _at, 46) {
                _at += 1
                var _weight = 100
                if js_date_digits(_b, _at, 1) < 0 { return Err("\\u0004") }
                while js_date_digits(_b, _at, 1) >= 0 {
                    _milli += _weight * js_date_digits(_b, _at, 1)
                    _weight /= 10
                    _at += 1
                }
            }
        }
        if js_byte(_b, _at, 90) { _at += 1 } else if js_byte(_b, _at, 43) || js_byte(_b, _at, 45) {
            let _h = js_date_digits(_b, _at + 1, 2)
            let _m = js_date_digits(_b, _at + 4, 2)
            if _h < 0 || _m < 0 || !js_byte(_b, _at + 3, 58) { return Err("\\u0004") }
            _odd = _h > 23 || _m > 59
            _off = (_h * 60 + _m) * (if js_byte(_b, _at, 45) { -60000 } else { 60000 })
            _at += 6
        } else { _zone = false }
    }
    if _at != _b.len || _month < 0 || _day < 0 || _hour < 0 || _minute < 0 || _second < 0 { return Err("\\u0004") }
    if _odd || _month < 1 || _month > 12 || _day < 1 || _day > 31 || _minute > 59 || _second > 59 { return Ok(0.0 / 0.0) }
    if _hour > 24 || (_hour == 24 && _minute + _second + _milli > 0) { return Ok(0.0 / 0.0) }
    if !_zone { return Err("\\u0004") }
    return Ok(js_date(toFloat(js_days(_year, _month, _day) * 86400000 + _hour * 3600000 + _minute * 60000 + _second * 1000 + _milli - _off)))
}`,
    needs: ['js_date', 'js_days', 'js_date_digits', 'js_byte'],
  },
  /** A date with other parts from `_at` on. One that is none gets a year all the same, and stays none without. */
  js_date_put: {
    code: `private fn js_date_put(_x: Float, _at: Int, _new: List<Float>) -> Float {
    if _x != _x && _at != 0 { return _x }
    for _one in _new { if _one - _one != 0.0 || js_size_of(_one) > 1000000000000000.0 { return 0.0 / 0.0 } }
    var _all = js_calendar(if _x != _x { 0 } else { toInt(_x) }).slice(0, 7)
    _all[1] = _all[1] - 1
    for _i in 0.._new.len { _all[_at + _i] = toInt(js_trunc(_new[_i])) }
    return js_date_made(_all[0], _all)
}`,
    needs: ['js_calendar', 'js_date_utc'],
  },
  /** The zone of the machine, or none where this system has no data about it: the JavaScript knows it. */
  js_zone: {
    code: `private const js_zone: Option<Zone> uses env, files = js_zone_of(environment("${DUORYN_ZONE}").getOr(""))

private fn js_zone_of(_name: Text) -> Option<Zone> uses files { return match timeZone(_name) { Ok(_z) { Some(_z) } Err(_) { None } } }`,
    uses: 'time',
  },
  /** What the clocks of the machine show at a time, as if that was the time in UTC. */
  js_date_there: {
    code: `private fn js_date_there(_x: Float) -> Result<Float> uses env, files {
    if _x != _x { return Ok(_x) }
    match js_zone {
        Some(_z) { return if js_size_of(_x) < ${ZONED} { Ok(_x + toFloat(zoneOffset(_z, toInt(_x)))) } else { Err("\\u0004") } }
        None { return Err("\\u0004") }
    }
}`,
    needs: ['js_zone', 'js_size_of'],
  },
  /** The other way: when the clocks of the machine show this. */
  js_date_here: {
    code: `private fn js_date_here(_x: Float) -> Result<Float> uses env, files {
    if _x != _x { return Ok(_x) }
    if js_size_of(_x) >= ${ZONED} { return Err("\\u0004") }
    match js_zone {
        Some(_z) { return match localMillis(_z, moment(toInt(_x))) { Ok(_ms) { Ok(toFloat(_ms)) } Err(_) { Err("\\u0004") } } }
        None { return Err("\\u0004") }
    }
}`,
    needs: ['js_zone', 'js_size_of'],
  },
  /** `date.getTimezoneOffset()`. Long ago, zones were apart by seconds as well. */
  js_zone_minutes: {
    code: `private fn js_zone_minutes(_x: Float) -> Result<Float> uses env, files {
    let _off = js_date_there(_x)? - _x
    return if _off % 60000.0 != 0.0 && _off == _off { Err("\\u0004") } else { Ok(0.0 - _off / 60000.0) }
}`,
    needs: ['js_date_there'],
  },
} as const
