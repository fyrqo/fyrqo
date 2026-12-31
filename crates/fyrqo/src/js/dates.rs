//! Dates as their time, in milliseconds since 1970: compiled code has no other value for one. `NaN` is no date.

use super::{MAX_TIME, Value, civil, utc};

/// `new Date(time).getTime()`: whole milliseconds, and `NaN` for a time that no date has.
pub fn clipped(time: &Value) -> Value {
    Value::Number(clip(time.to_number()))
}

fn clip(time: f64) -> f64 {
    // Never -0, as JavaScript has it.
    if time.abs() <= MAX_TIME { time.trunc() + 0.0 } else { f64::NAN }
}

/// What `date.getUTCDay()` and the like ask for.
#[derive(Clone, Copy)]
pub enum Part {
    FullYear,
    Month,
    Date,
    Day,
    Hours,
    Minutes,
    Seconds,
    Milliseconds,
}

/// `date.getUTCDay()` for the time of the date.
#[allow(clippy::cast_precision_loss)]
pub fn part(time: &Value, part: Part) -> Value {
    let time = time.to_number();
    if time.is_nan() {
        return Value::Number(f64::NAN);
    }
    let (year, month, date, hours, minutes, seconds, milliseconds, day) = civil(time);
    let of = match part {
        Part::FullYear => year,
        Part::Month => month - 1,
        Part::Date => date,
        Part::Day => day,
        Part::Hours => hours,
        Part::Minutes => minutes,
        Part::Seconds => seconds,
        Part::Milliseconds => milliseconds,
    };
    Value::Number(of as f64)
}

/// More than any part of a date has: a larger one gives no date, and its sum would not be exact.
const MOST: f64 = 1e16;
/// The same for the months: a day beyond them is no date either.
const MOST_MONTHS: f64 = 1e8;

/// `Date.UTC(year, month, day, …)`. A part beyond its range goes on into the next: the 13th month is January.
pub fn utc_of(given: &[Value]) -> Value {
    let mut parts = [f64::NAN, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0];
    for (part, value) in parts.iter_mut().zip(given) {
        *part = value.to_number().trunc();
    }
    // Two digits are a year of the last century.
    if (0.0..=99.0).contains(&parts[0]) {
        parts[0] += 1900.0;
    }
    Value::Number(made_of(parts))
}

/// `date.setUTCHours(0, 0, 0, 0)` for the time of the date: what it has then. `given` begins at `first`.
#[allow(clippy::cast_precision_loss)]
pub fn set(time: &Value, first: Part, given: &[Value]) -> Value {
    let from = match first {
        Part::FullYear => 0,
        Part::Month => 1,
        Part::Date | Part::Day => 2,
        Part::Hours => 3,
        Part::Minutes => 4,
        Part::Seconds => 5,
        Part::Milliseconds => 6,
    };
    let mut time = time.to_number();
    if time.is_nan() {
        // Only a year makes a date of what is none.
        if from > 0 {
            return Value::Number(f64::NAN);
        }
        time = 0.0;
    }
    let (year, month, date, hours, minutes, seconds, milliseconds, _) = civil(time);
    let mut parts = [year, month - 1, date, hours, minutes, seconds, milliseconds].map(|part| part as f64);
    for (part, value) in parts[from..].iter_mut().zip(given) {
        *part = value.to_number().trunc();
    }
    Value::Number(made_of(parts))
}

/// The time of a date with these parts, and `NaN` when there is none.
#[allow(clippy::cast_possible_truncation)]
fn made_of(parts: [f64; 7]) -> f64 {
    if parts.iter().any(|part| part.is_nan() || part.abs() > MOST) {
        return f64::NAN;
    }
    let [year, month, day, hours, minutes, seconds, milliseconds] = parts;
    // The days and the time each are exact in a number, their sum need not be.
    let months = year * 12.0 + month;
    if months.abs() > MOST_MONTHS {
        return f64::NAN;
    }
    let first = utc(0, months as i64 + 1, 1, 0, 0, 0, 0);
    let of_day = hours * 3_600_000.0 + minutes * 60_000.0 + seconds * 1000.0 + milliseconds;
    clip((first / 86_400_000.0 + day - 1.0) * 86_400_000.0 + of_day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn number(value: &Value) -> f64 {
        value.to_number()
    }

    fn at(parts: &[f64]) -> f64 {
        number(&utc_of(&parts.iter().map(|n| Value::Number(*n)).collect::<Vec<_>>()))
    }

    #[test]
    fn a_date_is_made_of_its_parts() {
        assert_eq!(at(&[2026.0, 0.0]), 1_767_225_600_000.0);
        assert_eq!(at(&[2025.0, 12.0, 1.0]), 1_767_225_600_000.0);
        assert_eq!(at(&[2026.0, 2.0, 0.0]), 1_772_236_800_000.0);
        assert_eq!(at(&[99.0, 11.0, 31.0, 23.0, 59.0, 59.0, 999.0]), 946_684_799_999.0);
        assert!(at(&[]).is_nan() && at(&[f64::NAN]).is_nan() && at(&[1e300, 0.0]).is_nan());
        assert!(at(&[275_760.0, 8.0, 14.0]).is_nan());
    }

    #[test]
    fn the_clock_goes_without_a_host() {
        assert!(crate::platform::current().is_none());
        assert!(number(&super::super::date_now()) > 1_767_225_600_000.0);
    }

    #[test]
    fn a_time_has_its_parts() {
        let time = Value::Number(-1.0);
        let all = [
            Part::FullYear,
            Part::Month,
            Part::Date,
            Part::Day,
            Part::Hours,
            Part::Minutes,
            Part::Seconds,
            Part::Milliseconds,
        ];
        let parts = all.map(|one| number(&part(&time, one)));
        assert_eq!(parts, [1969.0, 11.0, 31.0, 3.0, 23.0, 59.0, 59.0, 999.0]);
        assert!(number(&part(&Value::Number(f64::NAN), Part::Day)).is_nan());
    }

    #[test]
    fn a_time_is_whole_and_in_range() {
        assert_eq!(number(&clipped(&Value::Number(1.9))), 1.0);
        assert!(number(&clipped(&Value::Number(-0.5))).is_sign_positive());
        assert!(number(&clipped(&Value::Number(8.64e15 + 2.0))).is_nan());
        assert_eq!(number(&clipped(&Value::Null)), 0.0);
    }
}
