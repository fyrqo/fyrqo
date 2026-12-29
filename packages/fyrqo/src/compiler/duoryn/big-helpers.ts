/** What JavaScript does with a `BigInt` and Duoryn's `Decimal` has no operation of its own for. */

const uses = 'decimal'
/** Past this many digits, JavaScript does it: it is quicker, and may run out of memory. */
const DIGITS = 2_000
/** So many bits of a number are looked at together: the most for which Duoryn divides the quick way. */
const PART = 2 ** 29

/** `a & b` and the like. A number below zero has endless ones in front of it, as in JavaScript. */
const bitwise = <Name extends string>(name: Name, of: string) =>
  ({
    code: `private fn ${name}(_a: Decimal, _b: Decimal) -> Result<Decimal> { return js_big_bits(_a, _b, (_x, _y) => ${of}(_x, _y)) }`,
    needs: ['js_big_bits'],
    uses,
  }) as const

export const BIG_HELPERS = {
  /** Takes the module with the type along. */
  js_big: { code: 'private fn js_big() -> Decimal { return Decimal {} }', uses },
  js_big_over: {
    code: `private fn js_big_over(_a: Decimal, _b: Decimal) -> Result<Decimal> { return if _b == decimal(0) { Err("\\u0004") } else { Ok(dividedBy(_a, _b, 0, Rounding.Down)) } }`,
    uses,
  },
  js_big_rest: {
    code: `private fn js_big_rest(_a: Decimal, _b: Decimal) -> Result<Decimal> { return if _b == decimal(0) { Err("\\u0004") } else { Ok(remainder(_a, _b)) } }`,
    uses,
  },
  js_big_power: {
    code: `private fn js_big_power(_a: Decimal, _n: Decimal) -> Result<Decimal> {
    let _times = decimalInt(_n).getOr(-1)
    if _times < 0 || _times * _a.decimalText().len > ${DIGITS} { return Err("\\u0004") }
    return Ok(raised(_a, _times))
}`,
    uses,
  },
  js_big_left: {
    code: `private fn js_big_left(_a: Decimal, _n: Decimal) -> Result<Decimal> {
    if _n < decimal(0) { return js_big_right(_a, -_n) }
    return Ok(_a * js_big_power(decimal(2), _n)?)
}`,
    needs: ['js_big_power', 'js_big_right'],
    uses,
  },
  js_big_right: {
    code: `private fn js_big_right(_a: Decimal, _n: Decimal) -> Result<Decimal> {
    if _n < decimal(0) { return js_big_left(_a, -_n) }
    return Ok(dividedBy(_a, js_big_power(decimal(2), _n)?, 0, Rounding.Floor))
}`,
    needs: ['js_big_power', 'js_big_left'],
    uses,
  },
  js_big_and: bitwise('js_big_and', 'bitAnd'),
  js_big_or: bitwise('js_big_or', 'bitOr'),
  js_big_xor: bitwise('js_big_xor', 'bitXor'),
  js_big_ends: {
    code: `private fn js_big_ends(_a: Decimal) -> Bool { return _a == decimal(0) || _a == decimal(-1) }`,
    uses,
  },
  js_big_bits: {
    code: `private fn js_big_bits(_a: Decimal, _b: Decimal, _of: fn(Int, Int) -> Int) -> Result<Decimal> {
    if max(_a.decimalText().len, _b.decimalText().len) > ${DIGITS} { return Err("\\u0004") }
    let _part = decimal(${PART})
    var _x = _a
    var _y = _b
    var _all = emptyList<Int>()
    while !js_big_ends(_x) || !js_big_ends(_y) {
        let _p = dividedBy(_x, _part, 0, Rounding.Floor)
        let _q = dividedBy(_y, _part, 0, Rounding.Floor)
        _all.push(_of(decimalInt(_x - _p * _part)?, decimalInt(_y - _q * _part)?))
        _x = _p
        _y = _q
    }
    var _out = decimalOf(_of(decimalInt(_x)?, decimalInt(_y)?))
    for _i in 0.._all.len { _out = _out * _part + decimalOf(_all[_all.len - 1 - _i]) }
    return Ok(_out)
}`,
    needs: ['js_big_ends'],
    uses,
  },
  js_big_number: {
    code: `private fn js_big_number(_x: Float) -> Result<Decimal> {
    if !js_integer(_x) { return Err("\\u0004") }
    return decimal(_x.fixed(0))
}`,
    needs: ['js_integer'],
    uses,
  },
  js_big_text: {
    code: `private fn js_big_text(_t: Text) -> Result<Decimal> {
    let _all = js_trim(_t)
    if _all == "" { return Ok(decimal(0)) }
    let _signed = _all.startsWith("-") || _all.startsWith("+")
    let _digits = if _signed { _all.slice(1, _all.len) } else { _all }
    if _digits == "" || _digits.len > ${DIGITS} { return Err("\\u0004") }
    let _bytes = _digits.asBytes()
    for _i in 0.._bytes.len { if _bytes[_i] < 48 || _bytes[_i] > 57 { return Err("\\u0004") } }
    let _n = decimal(_digits)?
    return Ok(if _all.startsWith("-") { -_n } else { _n })
}`,
    needs: ['js_trim'],
    uses,
  },
} as const
