//! Cron expressions and their next run in a time zone, as `packages/fyrqo/src/jobs/cron.ts` computes them (the
//! parity fixture `tests/fixtures/jobs.json` checks both): five fields, lists, ranges, steps, month and day names,
//! `7` for Sunday, the aliases, and Vixie cron's rules for the day fields and for clock changes. The zone's offsets
//! come from the build (`jobs.json`): this runtime has no time zone database.

use crate::js::civil;

/// A parsed expression: the values each field allows.
#[derive(Clone, Debug)]
pub struct Cron {
    minute: [bool; 60],
    hour: [bool; 24],
    day: [bool; 32],
    month: [bool; 13],
    weekday: [bool; 7],
    day_star: bool,
    weekday_star: bool,
    /// The minute or the hour field starts with `*`: it runs on real time when clocks change.
    wildcard: bool,
}

const ALIASES: &[(&str, &str)] = &[
    ("@yearly", "0 0 1 1 *"),
    ("@annually", "0 0 1 1 *"),
    ("@monthly", "0 0 1 * *"),
    ("@weekly", "0 0 * * 0"),
    ("@daily", "0 0 * * *"),
    ("@midnight", "0 0 * * *"),
    ("@hourly", "0 * * * *"),
];
const MONTHS: &[&str] = &["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS: &[&str] = &["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

struct Field {
    name: &'static str,
    min: usize,
    max: usize,
    names: &'static [&'static str],
    base: usize,
}

const MINUTES: Field = Field { name: "minute", min: 0, max: 59, names: &[], base: 0 };
const HOURS: Field = Field { name: "hour", min: 0, max: 23, names: &[], base: 0 };
const DATES: Field = Field { name: "day of month", min: 1, max: 31, names: &[], base: 0 };
const MONTH: Field = Field { name: "month", min: 1, max: 12, names: MONTHS, base: 1 };
const WEEKDAY: Field = Field { name: "day of week", min: 0, max: 7, names: DAYS, base: 0 };

fn value(text: &str, f: &Field) -> Result<usize, String> {
    let lower = text.to_ascii_lowercase();
    if let Some(i) = f.names.iter().position(|n| *n == lower) {
        return Ok(i + f.base);
    }
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("{}: \"{text}\" is not a number", f.name));
    }
    let n: usize = text.parse().map_err(|_| format!("{}: \"{text}\" is not a number", f.name))?;
    if n < f.min || n > f.max {
        return Err(format!("{}: {n} is outside {}-{}", f.name, f.min, f.max));
    }
    Ok(n)
}

fn field(text: &str, f: &Field) -> Result<Vec<bool>, String> {
    let mut out = vec![false; f.max + 1];
    for item in text.split(',') {
        let mut parts = item.split('/');
        let range = parts.next().unwrap_or_default();
        let step_text = parts.next();
        if parts.next().is_some() || range.is_empty() {
            return Err(format!("{}: \"{item}\"", f.name));
        }
        let step = match step_text {
            None => 1,
            Some(s) if !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) => s.parse::<usize>().unwrap_or(0),
            Some(_) => 0,
        };
        if step < 1 {
            return Err(format!("{}: step \"{}\" is not a whole number from 1", f.name, step_text.unwrap_or_default()));
        }
        let (lo, hi) = if range == "*" {
            (f.min, f.max)
        } else if let Some((a, b)) = range.split_once('-') {
            let (lo, hi) = (value(a, f)?, value(b, f)?);
            if hi < lo {
                return Err(format!("{}: {range} runs backwards", f.name));
            }
            (lo, hi)
        } else {
            let lo = value(range, f)?;
            // `5/15` is `5-max/15`.
            (lo, if step_text.is_none() { lo } else { f.max })
        };
        let mut v = lo;
        while v <= hi {
            out[v] = true;
            v += step;
        }
    }
    Ok(out)
}

fn array<const N: usize>(v: &[bool]) -> [bool; N] {
    let mut out = [false; N];
    for (o, x) in out.iter_mut().zip(v) {
        *o = *x;
    }
    out
}

/// Parses a cron expression; the error names the field and why.
pub fn parse(expression: &str) -> Result<Cron, String> {
    let trimmed = expression.trim();
    let lower = trimmed.to_ascii_lowercase();
    let text = ALIASES.iter().find(|(a, _)| *a == lower).map_or(trimmed, |(_, e)| e);
    let parts: Vec<&str> = text.split_whitespace().collect();
    let [minute, hour, day, month, weekday] = parts[..] else {
        return Err(format!(
            "\"{expression}\" has {} fields; a cron expression has five (minute hour day month weekday)",
            parts.len().max(1)
        ));
    };
    let mut days = field(weekday, &WEEKDAY)?;
    // Sunday is 0 and 7.
    if days[7] {
        days[0] = true;
    }
    Ok(Cron {
        minute: array(&field(minute, &MINUTES)?),
        hour: array(&field(hour, &HOURS)?),
        day: array(&field(day, &DATES)?),
        month: array(&field(month, &MONTH)?),
        weekday: array(&days),
        day_star: day.starts_with('*'),
        weekday_star: weekday.starts_with('*'),
        wildcard: minute.starts_with('*') || hour.starts_with('*'),
    })
}

impl Cron {
    /// Whether a local date matches the day fields (a restricted day of month and day of week match either).
    fn day_matches(&self, day: usize, weekday: usize) -> bool {
        match (self.day_star, self.weekday_star) {
            (true, true) => true,
            (true, false) => self.weekday[weekday],
            (false, true) => self.day[day],
            (false, false) => self.day[day] || self.weekday[weekday],
        }
    }
    /// The minutes of an hour it allows (`0` of `@hourly`): what a host's cron trigger lists.
    pub fn minutes(&self) -> impl Iterator<Item = usize> + '_ {
        self.minute.iter().enumerate().filter(|(_, on)| **on).map(|(m, _)| m)
    }
}

const MINUTE: i64 = 60_000;
const DAY: i64 = 86_400_000;
/// Steps a search may take: a schedule that never matches (`0 0 30 2 *`) has no next run.
const STEPS: usize = 100_000;

/// Local calendar fields of a wall time (ms, read as UTC): month, day, weekday, hour, minute.
#[allow(clippy::cast_precision_loss, clippy::cast_sign_loss, clippy::cast_possible_truncation)]
fn local(wall: i64) -> (usize, usize, usize, usize, usize) {
    let (_, month, day, hour, minute, _, _, weekday) = civil(wall as f64);
    (month as usize, day as usize, weekday as usize, hour as usize, minute as usize)
}

fn next_in(set: &[bool], from: usize) -> Option<usize> {
    (from + 1..set.len()).find(|v| set[*v])
}

/// No offset: UTC.
pub fn utc(_: i64) -> i64 {
    0
}

/// The first minute strictly after `after` (ms) the expression matches, its fields read on the wall clock
/// `offset_at` (minutes east of UTC at an instant) gives; `None` when none comes within the search's reach.
#[allow(clippy::cast_possible_wrap)]
pub fn next_run(cron: &Cron, after: i64, offset_at: &dyn Fn(i64) -> i64) -> Option<i64> {
    let mut t = (after.div_euclid(MINUTE) + 1) * MINUTE;
    for _ in 0..STEPS {
        let off = offset_at(t);
        if !cron.wildcard && skipped(cron, t, off, offset_at) {
            return Some(t);
        }
        let (month, day, weekday, h, m) = local(t + off * MINUTE);
        let (hi, mi) = (h as i64, m as i64);
        // Jumps to a later local time `minutes` ahead when the offset there is the same; else to the next local
        // hour, where the search goes on.
        let ahead = |minutes: i64| -> i64 {
            let target = t + minutes * MINUTE;
            if offset_at(target) == off { target } else { t + (60 - mi) * MINUTE }
        };
        if !cron.month[month] || !cron.day_matches(day, weekday) {
            t = ahead((24 - hi) * 60 - mi);
            continue;
        }
        if !cron.hour[h] {
            t = ahead(next_in(&cron.hour, h).map_or((24 - hi) * 60 - mi, |n| (n as i64 - hi) * 60 - mi));
            continue;
        }
        if !cron.minute[m] {
            t += next_in(&cron.minute, m).map_or(60 - mi, |n| n as i64 - mi) * MINUTE;
            continue;
        }
        if !cron.wildcard && repeated(t, off, offset_at) {
            t += MINUTE;
            continue;
        }
        return Some(t);
    }
    None
}

/// Whether a local wall time matches every field.
fn matches(cron: &Cron, wall: i64) -> bool {
    let (month, day, weekday, h, m) = local(wall);
    cron.month[month] && cron.day_matches(day, weekday) && cron.hour[h] && cron.minute[m]
}

/// Whether the clock jumped forward at `t` over a local time the expression matches: it runs at `t` instead.
fn skipped(cron: &Cron, t: i64, off: i64, offset_at: &dyn Fn(i64) -> i64) -> bool {
    (offset_at(t - MINUTE)..off).any(|k| matches(cron, t + k * MINUTE))
}

/// Whether this local time already happened earlier (the hour a clock goes back): it runs the first time only.
fn repeated(t: i64, off: i64, offset_at: &dyn Fn(i64) -> i64) -> bool {
    let before = offset_at(t - DAY);
    if before <= off {
        return false;
    }
    offset_at(t + (off - before) * MINUTE) == before
}

/// The offset at an instant from a zone's table (`[[from, offset], …]` in `jobs.json`): the last entry at or before
/// it, the first entry's before the table starts.
#[allow(clippy::cast_possible_truncation)]
pub fn offset_in(table: &[Vec<f64>]) -> impl Fn(i64) -> i64 + '_ {
    move |time: i64| {
        let at = |i: usize| table.get(i).and_then(|e| e.get(1)).copied().unwrap_or(0.0) as i64;
        let from = |i: usize| table.get(i).and_then(|e| e.first()).copied().unwrap_or(0.0) as i64;
        // Binary search for the last entry starting at or before `time`.
        let (mut lo, mut hi) = (0usize, table.len());
        while lo < hi {
            let mid = (lo + hi) / 2;
            if from(mid) <= time { lo = mid + 1 } else { hi = mid }
        }
        at(lo.saturating_sub(1))
    }
}
