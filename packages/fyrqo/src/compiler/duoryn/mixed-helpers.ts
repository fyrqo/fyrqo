/** Values that are of one kind or another: `string | number`. */

const NONE = 'let _none = emptyList'

export const MIXED_HELPERS = {
  /** Brings the type. A bigint is its digits. */
  js_mixed: {
    code: `enum JsMixed {
    MixedText(text: Text)
    MixedNumber(number: Float)
    MixedFlag(flag: Bool)
    MixedBig(digits: Text)
}

private fn js_mixed(_x: JsMixed) -> JsMixed { return _x }`,
  },
  /** What TypeScript has found out before that it is. */
  js_mixed_text: {
    code: `private fn js_mixed_text(_x: JsMixed) -> Text {
    return match _x { MixedText(_v) { _v } else { ${NONE}<Text>(); _none[0] } }
}`,
    needs: ['js_mixed'],
  },
  js_mixed_number: {
    code: `private fn js_mixed_number(_x: JsMixed) -> Float {
    return match _x { MixedNumber(_v) { _v } else { ${NONE}<Float>(); _none[0] } }
}`,
    needs: ['js_mixed'],
  },
  js_mixed_flag: {
    code: `private fn js_mixed_flag(_x: JsMixed) -> Bool {
    return match _x { MixedFlag(_v) { _v } else { ${NONE}<Bool>(); _none[0] } }
}`,
    needs: ['js_mixed'],
  },
  js_mixed_big: {
    code: `private fn js_mixed_big(_x: JsMixed) -> Decimal {
    let _digits = match _x { MixedBig(_v) { _v } else { ${NONE}<Text>(); _none[0] } }
    return decimal(_digits).getOr(decimal(0))
}`,
    needs: ['js_mixed'],
    uses: 'decimal',
  },
  /** `String(value)` */
  js_mixed_shown: {
    code: `private fn js_mixed_shown(_x: JsMixed) -> Text {
    return match _x {
        MixedText(_v) { _v }
        MixedNumber(_v) { js_number(_v) }
        MixedFlag(_v) { js_flag(_v) }
        MixedBig(_v) { _v }
    }
}`,
    needs: ['js_flag', 'js_mixed', 'js_number'],
  },
  /** As a page shows it: a flag is nothing. */
  js_mixed_drawn: {
    code: `private fn js_mixed_drawn(_x: JsMixed) -> Text {
    return match _x { MixedFlag(_) { "" } else { js_mixed_shown(_x) } }
}`,
    needs: ['js_mixed_shown'],
  },
  js_mixed_json: {
    code: `private fn js_mixed_json(_x: JsMixed) -> Text {
    return match _x {
        MixedText(_v) { toJson(_v) }
        MixedNumber(_v) { js_json(_v) }
        else { js_mixed_shown(_x) }
    }
}`,
    needs: ['js_json', 'js_mixed_shown'],
  },
  /** The same for JSON, as `js_written` writes it. */
  js_json_true: {
    code: `private fn js_json_true(_t: Text) -> Bool {
    return !["null", "false", "0", "\\"\\""].contains(_t)
}`,
  },
  js_mixed_true: {
    code: `private fn js_mixed_true(_x: JsMixed) -> Bool {
    return match _x {
        MixedText(_v) { _v != "" }
        MixedNumber(_v) { js_true(_v) }
        MixedFlag(_v) { _v }
        MixedBig(_v) { _v != "0" }
    }
}`,
    needs: ['js_mixed', 'js_true'],
  },
  /** `typeof value` */
  js_mixed_kind: {
    code: `private fn js_mixed_kind(_x: JsMixed) -> Text {
    return match _x { MixedText(_) { "string" } MixedNumber(_) { "number" } MixedFlag(_) { "boolean" } MixedBig(_) { "bigint" } }
}`,
    needs: ['js_mixed'],
  },
  /** `a === b` */
  js_mixed_same: {
    code: `private fn js_mixed_same(_a: JsMixed, _b: JsMixed) -> Bool {
    return match _a {
        MixedText(_v) { match _b { MixedText(_w) { _v == _w } else { false } } }
        MixedNumber(_v) { match _b { MixedNumber(_w) { _v == _w } else { false } } }
        MixedFlag(_v) { match _b { MixedFlag(_w) { _v == _w } else { false } } }
        MixedBig(_v) { match _b { MixedBig(_w) { _v == _w } else { false } } }
    }
}`,
    needs: ['js_mixed'],
  },
  /** `Number(value)` */
  js_mixed_from: {
    code: `private fn js_mixed_from(_x: JsMixed) -> Float {
    return match _x {
        MixedText(_v) { js_from(_v) }
        MixedNumber(_v) { _v }
        MixedFlag(_v) { if _v { 1.0 } else { 0.0 } }
        MixedBig(_v) { js_from(_v) }
    }
}`,
    needs: ['js_from', 'js_mixed'],
  },
} as const
