//! `n.toString(radix)`.

use super::{Value, number_to_string, thrown};

/// `value.toString(radix)`: only a number is written with other digits.
///
/// # Errors
/// A `RangeError` for a radix that is not between 2 and 36.
pub fn based(value: &Value, radix: &Value) -> crate::Result<Value> {
    let &Value::Number(n) = value else { return Ok(Value::str(value.to_js_string())) };
    let base = if matches!(radix, Value::Undefined) { 10.0 } else { radix.to_number().trunc() };
    if !(2.0..=36.0).contains(&base) {
        return Err(thrown("RangeError", "toString() radix argument must be between 2 and 36"));
    }
    #[allow(clippy::float_cmp)]
    if base == 10.0 || !n.is_finite() {
        return Ok(Value::str(number_to_string(n)));
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Ok(Value::str(written(n, base as u32)))
}

/// A whole number in parts of 32 bits, the lowest first.
type Parts = Vec<u32>;

/// `mantissa * 2^shift`, for a shift that leaves nothing below zero.
fn shifted(mantissa: u64, shift: usize) -> Parts {
    let mut parts = vec![0; shift / 32];
    let wide = u128::from(mantissa) << (shift % 32);
    #[allow(clippy::cast_possible_truncation)]
    parts.extend((0..4).map(|i| (wide >> (32 * i)) as u32));
    parts
}

/// Multiplies `parts` by `radix`, in as many parts as there are. Gives what goes beyond them.
#[allow(clippy::cast_possible_truncation)]
fn times(parts: &mut Parts, radix: u32) -> u32 {
    let mut over = 0;
    for part in parts {
        let product = u64::from(*part) * u64::from(radix) + over;
        *part = product as u32;
        over = product >> 32;
    }
    over as u32
}

/// Divides `parts` by `radix`. Gives the rest.
#[allow(clippy::cast_possible_truncation)]
fn divided(parts: &mut Parts, radix: u32) -> u32 {
    let mut rest = 0;
    for part in parts.iter_mut().rev() {
        let whole = rest << 32 | u64::from(*part);
        *part = (whole / u64::from(radix)) as u32;
        rest = whole % u64::from(radix);
    }
    while parts.last() == Some(&0) {
        parts.pop();
    }
    rest as u32
}

/// Whether `a + b` is more than one, for two fractions with the same number of parts.
fn beyond_one(a: &Parts, b: &Parts) -> bool {
    let mut over = 0;
    let mut rest = 0;
    for (a, b) in a.iter().zip(b) {
        let sum = u64::from(*a) + u64::from(*b) + over;
        rest |= sum & u64::from(u32::MAX);
        over = sum >> 32;
    }
    over > 0 && rest > 0
}

/// The number as Bun writes it: a whole number has all of its digits, and a fraction as many as it takes to tell the
/// number from the next one. Node and Deno do the same with sums that are rounded, so their last digits can differ.
fn written(n: f64, radix: u32) -> String {
    let bits = n.abs().to_bits();
    let (exponent, low) = ((bits >> 52) & 0x7FF, bits & ((1 << 52) - 1));
    // The number is `mantissa / 2^below`, or `mantissa * 2^above`.
    let mantissa = if exponent == 0 { low } else { low | 1 << 52 };
    #[allow(clippy::cast_possible_truncation)]
    let exponent = exponent.max(1) as usize;
    let (above, below) = (exponent.saturating_sub(1075), 1075_usize.saturating_sub(exponent));
    let mut whole = if below < 64 { shifted(mantissa >> below, above) } else { Vec::new() };
    let mut places: Vec<u32> = Vec::new();
    if below > 0 {
        // One bit more, for half of the way to the next number.
        let size = (below + 1).div_ceil(32);
        let up = size * 32 - below;
        let rest = if below < 64 { mantissa & ((1 << below) - 1) } else { mantissa };
        let fraction = |of: u64, shift: usize| {
            let mut parts = shifted(of, shift);
            parts.resize(size, 0);
            parts
        };
        let (mut left, mut near) = (fraction(rest, up), fraction(1, up - 1));
        let is_less = |a: &Parts, b: &Parts| a.iter().rev().lt(b.iter().rev());
        let mut half = vec![0; size];
        half[size - 1] = 1 << 31;
        while !is_less(&left, &near) {
            let digit = times(&mut left, radix);
            places.push(digit);
            let is_all = times(&mut near, radix) > 0;
            let is_up = is_less(&half, &left) || (left == half && digit & 1 == 1);
            if is_up && (is_all || beyond_one(&left, &near)) {
                // Up to the next one, which may carry over the point.
                while places.last().is_some_and(|last| last + 1 >= radix) {
                    places.pop();
                }
                match places.last_mut() {
                    Some(last) => *last += 1,
                    // Below 2^53: the lowest part has room, or hands one on.
                    None => whole = shifted((mantissa >> below.min(63)) + 1, 0),
                }
                break;
            }
            if is_all {
                break;
            }
        }
    }
    let mut digits = Vec::new();
    while whole.iter().any(|part| *part > 0) {
        digits.push(divided(&mut whole, radix));
    }
    if digits.is_empty() {
        digits.push(0);
    }
    let letter = |digit: &u32| char::from_digit(*digit, radix).unwrap_or('0');
    let mut out = String::with_capacity(digits.len() + places.len() + 2);
    if n < 0.0 {
        out.push('-');
    }
    out.extend(digits.iter().rev().map(letter));
    if !places.is_empty() {
        out.push('.');
        out.extend(places.iter().map(letter));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_bun_writes_them() {
        // Written by Bun: `[String(n), radix, n.toString(radix)]`.
        let all: Vec<(String, f64, String)> =
            serde_json::from_str(include_str!("../../tests/fixtures/radix.json")).unwrap();
        for (number, radix, want) in all {
            let n = Value::Number(number.parse().unwrap());
            let got = based(&n, &Value::Number(radix)).unwrap();
            assert_eq!(got.to_js_string(), want, "({number}).toString({radix})");
        }
    }

    #[test]
    fn the_radix_has_a_range_and_other_values_have_their_text() {
        let two = Value::Number(2.0);
        assert!(based(&two, &Value::Number(1.0)).is_err() && based(&two, &Value::Number(37.0)).is_err());
        assert!(based(&two, &Value::Null).is_err());
        assert_eq!(based(&Value::Number(1.5), &Value::Undefined).unwrap().to_js_string(), "1.5");
        assert_eq!(based(&Value::Number(f64::NAN), &two).unwrap().to_js_string(), "NaN");
        assert_eq!(based(&Value::str("a"), &two).unwrap().to_js_string(), "a");
    }
}
