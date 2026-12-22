//! `fyrqo/fmt` in Rust: numbers, plurals, dates and sizes, with the same output as the TS
//! package (no locale data, UTC dates). Compiled TS calls these with JS values.

use crate::Result;
use crate::js::{Value, civil, math, number_to_string, utc};

fn arg(args: &[Value], i: usize) -> Value {
    args.get(i).cloned().unwrap_or_default()
}

fn opt_str(o: &Value, key: &str, default: &str) -> String {
    match o.get(key) {
        Value::Undefined => default.to_string(),
        v => v.to_js_string(),
    }
}

/// `number(n, { decimals, separator, point })`.
pub fn number(args: &[Value]) -> Result<Value> {
    let n = arg(args, 0).to_number();
    let options = arg(args, 1);
    if !n.is_finite() {
        return Ok(Value::str(number_to_string(n)));
    }
    let decimals = options.get("decimals");
    let text = if matches!(decimals, Value::Undefined) {
        number_to_string(n)
    } else {
        Value::Number(n).try_to_fixed(&decimals)?.to_js_string()
    };
    if text.contains(['e', 'E']) {
        return Ok(Value::str(text));
    }
    let (negative, body) = match text.strip_prefix('-') {
        Some(rest) => (rest.bytes().any(|b| b != b'.' && b != b'0'), rest),
        None => (false, text.as_str()),
    };
    let (int, frac) = match body.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (body, None),
    };
    let sep = opt_str(&options, "separator", ",");
    let mut out = String::from(if negative { "-" } else { "" });
    let len = int.chars().count();
    for (i, c) in int.chars().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push_str(&sep);
        }
        out.push(c);
    }
    if let Some(f) = frac {
        out.push_str(&opt_str(&options, "point", "."));
        out.push_str(f);
    }
    Ok(Value::str(out))
}

/// `plural(n, one, other = one + 's')`.
pub fn plural(args: &[Value]) -> Result<Value> {
    let n = arg(args, 0);
    let one = arg(args, 1).to_js_string();
    let other = match arg(args, 2) {
        Value::Undefined => format!("{one}s"),
        v => v.to_js_string(),
    };
    let word = if n.to_number() == 1.0 { one } else { other };
    Ok(Value::str(format!("{} {word}", number(&[n])?.to_js_string())))
}

/// Exactly `n` ASCII digits at `*at`, moving past them.
fn digits(b: &[u8], at: &mut usize, n: usize) -> Option<i64> {
    let s = b.get(*at..*at + n)?;
    if !s.iter().all(u8::is_ascii_digit) {
        return None;
    }
    *at += n;
    Some(s.iter().fold(0, |acc, d| acc * 10 + i64::from(d - b'0')))
}

/// The text `toTime` reads, after JavaScript's trim: `YYYY-MM-DD`, then optionally a `T` or a space and `HH:mm`,
/// `:ss` and a fraction of one or more digits (the first three count), then optionally `Z`, `±HH:mm` or `±HHmm`,
/// which also follows a date alone. Fields are not range-checked: they roll over as `Date.UTC` rolls them. The TS
/// `toTime` reads the same grammar with one regular expression; `tests/fixtures/fmt.json` holds both to it.
fn parse_time(text: &str) -> Option<f64> {
    let b = crate::js::trim_space(text).as_bytes();
    let mut at = 0;
    let dash = |at: &mut usize| (b.get(*at) == Some(&b'-')).then(|| *at += 1);
    let y = digits(b, &mut at, 4)?;
    dash(&mut at)?;
    let mo = digits(b, &mut at, 2)?;
    dash(&mut at)?;
    let d = digits(b, &mut at, 2)?;
    let (mut h, mut mi, mut s, mut ms) = (0, 0, 0, 0);
    if matches!(b.get(at), Some(b'T' | b' ')) {
        at += 1;
        h = digits(b, &mut at, 2)?;
        (b.get(at) == Some(&b':')).then_some(())?;
        at += 1;
        mi = digits(b, &mut at, 2)?;
        if b.get(at) == Some(&b':') {
            at += 1;
            s = digits(b, &mut at, 2)?;
            if b.get(at) == Some(&b'.') && b.get(at + 1).is_some_and(u8::is_ascii_digit) {
                at += 1;
                let start = at;
                while b.get(at).is_some_and(u8::is_ascii_digit) {
                    at += 1;
                }
                ms = b[start..at].iter().chain(b"00").take(3).fold(0, |acc, d| acc * 10 + i64::from(d - b'0'));
            }
        }
    }
    let mut offset = 0;
    match b.get(at) {
        Some(b'Z') => at += 1,
        Some(&sign @ (b'+' | b'-')) => {
            at += 1;
            let zh = digits(b, &mut at, 2)?;
            if b.get(at) == Some(&b':') {
                at += 1;
            }
            let zm = digits(b, &mut at, 2)?;
            offset = if sign == b'-' { -1 } else { 1 } * (zh * 60 + zm) * 60_000;
        }
        _ => {}
    }
    #[allow(clippy::cast_precision_loss)]
    (at == b.len()).then(|| utc(y, mo, d, h, mi, s, ms) - offset as f64)
}

/// `toTime(value)`: ms since the epoch from a number or an ISO date (NaN if invalid).
pub fn to_time(args: &[Value]) -> Result<Value> {
    Ok(Value::Number(time_of(&arg(args, 0))))
}

fn time_of(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        Value::String(s) => parse_time(s).unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TOKENS: [&str; 11] = ["YYYY", "MMMM", "MMM", "MM", "M", "DD", "D", "ddd", "HH", "mm", "ss"];

/// `date(value, pattern = 'YYYY-MM-DD')` in UTC.
#[allow(clippy::cast_sign_loss, clippy::cast_possible_truncation)]
pub fn date(args: &[Value]) -> Result<Value> {
    let t = time_of(&arg(args, 0));
    let pattern = match arg(args, 1) {
        Value::Undefined => "YYYY-MM-DD".to_string(),
        v => v.to_js_string(),
    };
    if !t.is_finite() || t.abs() > 8.64e15 {
        return Ok(Value::str("Invalid Date"));
    }
    let (y, m, d, h, mi, s, _, wd) = civil(t);
    // Only a `[` before the last `]` opens literal text, so an unclosed run of `[` is not searched to the end from each
    // one (quadratic); the output is the same.
    let last_close = pattern.rfind(']');
    let mut out = String::new();
    let mut rest = pattern.as_str();
    while !rest.is_empty() {
        if let Some(inner) = rest.strip_prefix('[')
            && last_close.is_some_and(|c| pattern.len() - rest.len() < c)
            && let Some(end) = inner.find(']')
        {
            out.push_str(&inner[..end]);
            rest = &inner[end + 1..];
            continue;
        }
        if let Some(tok) = TOKENS.iter().find(|t| rest.starts_with(**t)) {
            let text = match *tok {
                "YYYY" => format!("{y:04}"),
                "MMMM" => MONTHS_LONG[(m - 1) as usize].to_string(),
                "MMM" => MONTHS[(m - 1) as usize].to_string(),
                "MM" => format!("{m:02}"),
                "M" => m.to_string(),
                "DD" => format!("{d:02}"),
                "D" => d.to_string(),
                "ddd" => DAYS[wd as usize].to_string(),
                "HH" => format!("{h:02}"),
                "mm" => format!("{mi:02}"),
                _ => format!("{s:02}"),
            };
            out.push_str(&text);
            rest = &rest[tok.len()..];
            continue;
        }
        let c = rest.chars().next().unwrap_or_default();
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    Ok(Value::str(out))
}

const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];

/// `bytes(n)`: 1024-based size with one decimal under 10.
pub fn bytes(args: &[Value]) -> Result<Value> {
    let mut v = arg(args, 0).to_number();
    let mut u = 0;
    while math::round(&Value::Number(v)).to_number().abs() >= 1024.0 && u < UNITS.len() - 1 {
        v /= 1024.0;
        u += 1;
    }
    let text = if u == 0 || v.abs() >= 10.0 {
        number_to_string(math::round(&Value::Number(v)).to_number())
    } else {
        number_to_string(math::round(&Value::Number(v * 10.0)).to_number() / 10.0)
    };
    Ok(Value::str(format!("{text} {}", UNITS[u])))
}
