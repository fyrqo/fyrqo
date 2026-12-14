//! A request's phases (RFC 0029): what `Server-Timing` shows, and what the server's slow-request log writes, with
//! the matched route for its metrics, spans and logs. The same as `packages/fyrqo/src/config/timing.ts` and
//! `server/observe.ts`: the same names in the same order (`SERVER_TIMING_PHASES`). Nothing here runs for a request
//! that is not timed: no clock is read unless one was asked for.

use crate::defaults::{ROUTE_HEADER, SERVER_TIMING_PHASES, TIMING_HEADER};
use http::{HeaderMap, HeaderValue};
use std::sync::{Mutex, OnceLock};

/// What a Fyrqo server asks of the app behind it, per request (between Fyrqo's own parts).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Observe {
    /// Put the matched route's pattern in `ROUTE_HEADER`.
    pub route: bool,
    /// Measure the phases into `TIMING_HEADER`.
    pub timing: bool,
}

/// A phase the app measures, in `SERVER_TIMING_PHASES` order (`total` is the server's, or in dev the app's own).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Hooks,
    Guard,
    Load,
    Render,
    Handler,
}

/// The phases the app measures: every name of `SERVER_TIMING_PHASES` but `total`.
const MEASURED: usize = 5;

/// Milliseconds as both runtimes write them: to a tenth.
fn ms(n: f64) -> String {
    crate::js::number_to_string((n * 10.0).round() / 10.0)
}

/// `"…"` for a `desc`: a quoted string of `Server-Timing`, its quotes and backslashes escaped.
fn quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// The phases of one request, in milliseconds, as they run.
#[derive(Default)]
pub struct Timing {
    /// By phase; a phase that did not run has none.
    spent: Mutex<[Option<f64>; MEASURED]>,
}

impl Timing {
    /// Adds `ms` to `phase`.
    pub fn add(&self, phase: Phase, ms: f64) {
        let mut spent = self.spent.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let slot = &mut spent[phase as usize];
        *slot = Some(slot.unwrap_or(0.0) + ms);
    }

    /// The entries of the phases that ran, `load` with the route as its `desc`, then `total` when given.
    pub fn entries(&self, route: Option<&str>, total: Option<f64>) -> String {
        let spent = *self.spent.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut out: Vec<String> = Vec::new();
        for (i, name) in SERVER_TIMING_PHASES.iter().enumerate() {
            let Some(v) = (if *name == "total" { total } else { spent.get(i).copied().flatten() }) else { continue };
            let desc = match route {
                Some(r) if *name == "load" && !r.is_empty() => format!(";desc={}", quoted(r)),
                _ => String::new(),
            };
            out.push(format!("{name}{desc};dur={}", ms(v)));
        }
        out.join(", ")
    }
}

/// `entries` with a `total` of `total_ms` added: the `Server-Timing` value a server sends.
pub fn with_total(entries: &str, total_ms: f64) -> String {
    let total = format!("total;dur={}", ms(total_ms));
    if entries.is_empty() { total } else { format!("{entries}, {total}") }
}

/// The durations of Fyrqo's phases in `Server-Timing` entries (others, and `total`, are skipped), in their order.
pub fn phases_of(entries: &str) -> Vec<(&'static str, f64)> {
    // Quoted strings (a `desc`) emptied first: a comma or semicolon in one separates nothing.
    let mut plain = String::with_capacity(entries.len());
    let (mut quoted, mut escaped) = (false, false);
    for c in entries.chars() {
        if quoted {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                quoted = false;
                plain.push('"');
            }
            continue;
        }
        if c == '"' {
            quoted = true;
        }
        plain.push(c);
    }
    let found: Vec<(&str, f64)> = plain
        .split(',')
        .filter_map(|entry| {
            let mut params = entry.split(';').map(str::trim);
            let name = params.next()?;
            let dur = params.find_map(|p| p.strip_prefix("dur="))?;
            Some((name, dur.parse::<f64>().ok().filter(|v| v.is_finite())?))
        })
        .collect();
    SERVER_TIMING_PHASES
        .iter()
        .filter(|name| **name != "total")
        .filter_map(|name| found.iter().rev().find(|(n, _)| n == name).map(|(_, v)| (*name, *v)))
        .collect()
}

/// One request's record: what was asked, the phases measured, and the route once matched. Shared by the request's
/// contexts (`Ctx::with_params` keeps it), so routing, renders and endpoints write into one.
pub struct Observed {
    pub(crate) asked: Observe,
    pub(crate) dev: bool,
    /// When the request began (`Platform::now_ms`), for dev's `total`.
    pub(crate) start: f64,
    pub(crate) timing: Option<Timing>,
    pub(crate) route: OnceLock<String>,
}

impl Observed {
    /// The record for a request, when the server asked for something or in dev; `None` (nothing made) otherwise.
    pub(crate) fn new(asked: Observe, dev: bool, start: impl FnOnce() -> f64) -> Option<Observed> {
        if !dev && !asked.route && !asked.timing {
            return None;
        }
        let timing = (dev || asked.timing).then(Timing::default);
        let start = if timing.is_some() { start() } else { 0.0 };
        Some(Observed { asked, dev, start, timing, route: OnceLock::new() })
    }

    /// Writes what the record holds: the route and phases for the server, or in dev `Server-Timing`.
    pub(crate) fn write(&self, headers: &mut HeaderMap, now: impl FnOnce() -> f64) {
        let route = self.route.get().map(String::as_str);
        if self.asked.route
            && let Some(v) = route.and_then(|r| HeaderValue::from_str(r).ok())
        {
            headers.insert(ROUTE_HEADER, v);
        }
        let Some(t) = &self.timing else { return };
        if self.dev {
            // Appended: an app's own `Server-Timing` entries stay.
            if let Ok(v) = HeaderValue::from_str(&t.entries(route, Some(now() - self.start))) {
                headers.append("server-timing", v);
            }
        } else {
            let entries = t.entries(route, None);
            if !entries.is_empty()
                && let Ok(v) = HeaderValue::from_str(&entries)
            {
                headers.insert(TIMING_HEADER, v);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phases_follow_the_shared_names() {
        let names = ["hooks", "guard", "load", "render", "handler"];
        assert_eq!(SERVER_TIMING_PHASES.len(), MEASURED + 1);
        assert_eq!(&SERVER_TIMING_PHASES[..MEASURED], names);
        assert_eq!(Phase::Handler as usize, MEASURED - 1);
    }

    #[test]
    fn entries_hold_the_phases_that_ran_in_order() {
        let t = Timing::default();
        t.add(Phase::Render, 2.04);
        t.add(Phase::Load, 1.0);
        t.add(Phase::Load, 0.25);
        assert_eq!(t.entries(Some("/blog/[slug]"), None), "load;desc=\"/blog/[slug]\";dur=1.3, render;dur=2");
        assert_eq!(with_total("", 3.0), "total;dur=3");
        let sent = with_total(&t.entries(Some("/a,\"b\";c"), None), 9.96);
        assert_eq!(phases_of(&format!("app;dur=1, {sent}")), vec![("load", 1.3), ("render", 2.0)]);
    }
}
