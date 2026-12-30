/** Bytes, hashes and keys: see `bytes.ts`. */

const crypto = 'crypto'

export const BYTE_HELPERS = {
  js_byte_list: {
    code: `private fn js_byte_list(_b: Bytes) -> List<Float> {
    var _out = filledList(_b.len, 0.0)
    for _i in 0.._b.len { _out[_i] = toFloat(_b[_i]) }
    return _out
}`,
  },
  js_bytes_empty: {
    code: `private fn js_bytes_empty(_n: Float) -> Result<Bytes> {
    if !(_n >= 0.0 && _n <= 1000000.0) { return Err("\\u0004") }
    return Ok(bytes(toInt(_n)))
}`,
  },
  js_bytes_slice: {
    code: `private fn js_bytes_slice(_b: Bytes, _from: Float, _to: Float) -> Bytes {
    let _a = js_place(_from, _b.len)
    let _z = js_place(_to, _b.len)
    return if _a < _z { _b.slice(_a, _z) } else { bytes(0) }
}`,
    needs: ['js_place'],
  },
  js_bytes_from: {
    code: `private fn js_bytes_from(_all: List<Float>) -> Bytes {
    var _out = bytes(_all.len)
    for _i in 0.._all.len {
        let _n = js_integral(_all[_i])
        _out[_i] = ((_n % 256) + 256) % 256
    }
    return _out
}

private fn js_integral(_x: Float) -> Int { return if _x != _x || abs(_x) > 9007199254740991.0 { 0 } else { toInt(_x) } }`,
  },
  /** `new TextDecoder().decode(bytes)` leaves out the mark of UTF-8. */
  js_bytes_text: {
    code: `private fn js_bytes_text(_b: Bytes) -> Text {
    if _b.len >= 3 && _b[0] == 239 && _b[1] == 187 && _b[2] == 191 { return lossyText(_b.slice(3, _b.len)) }
    return lossyText(_b)
}`,
  },
  js_sha1: { code: 'private fn js_sha1(_b: Bytes) -> Bytes { return sha1(_b) }', uses: crypto },
  js_sha256: {
    code: 'private fn js_sha256(_b: Bytes) -> Bytes { return sha256(_b) }',
    uses: crypto,
  },
  js_sha512: {
    code: 'private fn js_sha512(_b: Bytes) -> Bytes { return sha512(_b) }',
    uses: crypto,
  },
  js_hex_text: {
    code: 'private fn js_hex_text(_b: Bytes) -> Text { return hexText(_b) }',
    uses: crypto,
  },
  js_base64: {
    code: 'private fn js_base64(_b: Bytes) -> Text { return base64(_b) }',
    uses: crypto,
  },
  js_base64_url: {
    code: 'private fn js_base64_url(_b: Bytes) -> Text { return base64Url(_b) }',
    uses: crypto,
  },
  /** What is no plain base64 is for JavaScript, which leaves out what it does not know. */
  js_read_base64: {
    code: `private fn js_read_base64(_t: Text) -> Result<Bytes> {
    match fromBase64(_t) { Ok(_b) { return Ok(_b) } Err(_) { return Err("\\u0004") } }
}`,
    uses: crypto,
  },
  js_random: {
    code: `private fn js_random(_n: Float) -> Result<Bytes> uses random {
    if !(_n >= 0.0 && _n <= 65536.0) { return Err("\\u0004") }
    return randomBytes(toInt(_n))
}`,
  },
  /** Brings the type of what `crypto.subtle.importKey()` gives. */
  js_key: {
    code: `record JsKey { hash: Int, secret: Bytes }

private fn js_key(_x: JsKey) -> JsKey { return _x }`,
  },
  js_sealed: {
    code: `private fn js_sealed(_key: JsKey, _data: Bytes) -> Result<Bytes> {
    if _key.hash == 256 { return Ok(hmacSha256(_key.secret, _data)) }
    if _key.hash == 512 { return Ok(hmacSha512(_key.secret, _data)) }
    return Err("\\u0004")
}`,
    needs: ['js_key'],
    uses: crypto,
  },
  js_same_bytes: {
    code: 'private fn js_same_bytes(_a: Bytes, _b: Bytes) -> Bool { return sameSecret(_a, _b) }',
    uses: crypto,
  },
  js_same_size: {
    code: `private fn js_same_size(_a: Bytes, _b: Bytes) -> Result<Bool> {
    if _a.len != _b.len { return Err("\\u0004") }
    return Ok(sameSecret(_a, _b))
}`,
    uses: crypto,
  },
} as const
