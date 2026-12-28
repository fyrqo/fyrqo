//! The text of a number, as `String(n)` gives it.

/// The whole numbers below this one each have an `f64` of their own, so their digits are the shortest text.
const WHOLE: f64 = 9_007_199_254_740_992.0;

/// With up to 15 digits no two decimal numbers share an `f64`: one that reads as `n` is the shortest text of `n`.
const SHORT: i64 = 1_000_000_000_000_000;

/// The digits after the point that prices and shares have. A number with more of them takes the general way.
const PLACES: usize = 3;
const THOUSAND: f64 = 1000.0;

/// `Number.prototype.toString()` (ECMAScript Number::toString).
pub fn number_to_string(n: f64) -> String {
    let mut out = String::new();
    write_number(&mut out, n);
    out
}

/// The same at the end of `out`, without a text of its own in between.
///
/// The general algorithm searches for the shortest digits. Most numbers of an app are whole or have a few digits after
/// the point, and are written without a search.
pub(crate) fn write_number(out: &mut String, n: f64) {
    let size = n.abs();
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss, clippy::float_cmp)]
    if size < WHOLE {
        let whole = size as i64;
        // `-0` is `0`.
        if whole as f64 == size {
            return write_digits(out, n < 0.0, whole as u64, 0);
        }
        // The division rounds as reading the decimal number does, so it tells whether these digits are all of them.
        let scaled = (size * THOUSAND + 0.5) as i64;
        if scaled < SHORT && scaled as f64 / THOUSAND == size {
            return write_digits(out, n < 0.0, scaled as u64, PLACES);
        }
    }
    if n.is_finite() {
        out.push_str(ryu_js::Buffer::new().format_finite(n));
    } else {
        out.push_str(if n.is_nan() {
            "NaN"
        } else if n > 0.0 {
            "Infinity"
        } else {
            "-Infinity"
        });
    }
}

/// Writes `digits`, the last `places` of them after a point and without the zeros at their end.
fn write_digits(out: &mut String, negative: bool, mut digits: u64, mut places: usize) {
    while places > 0 && digits.is_multiple_of(10) {
        digits /= 10;
        places -= 1;
    }
    // A sign, 16 digits and a point.
    let (mut text, mut at) = ([b'0'; 18], 18);
    let mut put = |byte: u8| {
        at -= 1;
        text[at] = byte;
    };
    let mut written = 0;
    while digits > 0 || written <= places {
        if places > 0 && written == places {
            put(b'.');
        }
        #[allow(clippy::cast_possible_truncation)]
        put(b'0' + (digits % 10) as u8);
        digits /= 10;
        written += 1;
    }
    if negative {
        put(b'-');
    }
    // ASCII, one character for each byte.
    out.push_str(std::str::from_utf8(&text[at..]).unwrap_or_default());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The general algorithm, for each number.
    fn general(n: f64) -> String {
        if n == 0.0 { "0".into() } else { ryu_js::Buffer::new().format(n).to_string() }
    }

    #[test]
    fn numbers_print_like_js() {
        for (n, s) in [
            (1.0, "1"),
            (-0.0, "0"),
            (0.0, "0"),
            (-1.0, "-1"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e21, "1e+21"),
            (999_999_999_999_999_900_000.0, "999999999999999900000"),
            (1e-7, "1e-7"),
            (0.000_001, "0.000001"),
            (0.001, "0.001"),
            (-0.05, "-0.05"),
            (1.005, "1.005"),
            (123_456_789.0, "123456789"),
            (9_007_199_254_740_991.0, "9007199254740991"),
            (9_007_199_254_740_992.0, "9007199254740992"),
            (9_007_199_254_740_994.0, "9007199254740994"),
            (-1e15, "-1000000000000000"),
            (999_999_999_999.999, "999999999999.999"),
            (4_503_599_627_370_495.5, "4503599627370495.5"),
            (f64::MAX, "1.7976931348623157e+308"),
            (5e-324, "5e-324"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
            (f64::NEG_INFINITY, "-Infinity"),
            (2.5, "2.5"),
        ] {
            assert_eq!(number_to_string(n), s);
        }
    }

    /// The short ways give what the general one does: on both sides of their limits, and for any number. What JavaScript
    /// itself gives is compared in `scripts/rust-parity-values.ts`.
    #[test]
    #[allow(clippy::cast_precision_loss)]
    fn the_short_ways_give_the_same_text() {
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        let mut random = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let same = |n: f64| {
            for n in [n, -n, n.next_up(), n.next_down()] {
                assert_eq!(number_to_string(n), general(n), "{:#x}", n.to_bits());
            }
        };
        for power in 0..70 {
            same(2f64.powi(power));
        }
        for power in -30..30 {
            same(10f64.powi(power));
        }
        for whole in 0..20_000 {
            same(f64::from(whole));
            same(f64::from(whole) / 1000.0);
        }
        for _ in 0..200_000 {
            let bits = random();
            same(f64::from_bits(bits));
            let whole = (bits >> (bits % 64)) as f64;
            for scale in [1.0, 10.0, 100.0, 1000.0, 10_000.0, 1e6] {
                same(whole / scale);
            }
        }
    }
}
