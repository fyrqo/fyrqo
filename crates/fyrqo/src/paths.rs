//! The one path rule every option that names paths uses (route lists, `headers`, `rateLimit`), as
//! `fyrqo/config/paths` has it in TS: the same cases in `tests/fixtures/paths.json` hold both to it.
//!
//! A pattern is a base: `/api` is `/api` and every path under it, by whole segments (never `/apiary`). `/` and
//! `/*` are every path. Elsewhere `*` is any one segment, and inside a segment any run of characters. `**` is any
//! number of segments, none included; at the end it adds nothing to the base (`/api/**` is `/api`). `exact`
//! matches the pattern's own path alone.

use crate::spec::{PathRule, RouteLists};

/// A pattern's segments; `/*` is the root, so every path.
fn segments(path: &str) -> Vec<&str> {
    if path == "/*" {
        return Vec::new();
    }
    path.split('/').filter(|s| !s.is_empty()).collect()
}

/// One segment against one pattern segment: equal, `*`, or a glob whose `*`s stand for any run of characters.
fn segment_matches(want: &str, got: &str) -> bool {
    if want == "*" {
        return true;
    }
    if !want.contains('*') {
        return want == got;
    }
    let mut parts: Vec<&str> = want.split('*').collect();
    let first = parts.remove(0);
    let last = parts.pop().unwrap_or("");
    if !got.starts_with(first) {
        return false;
    }
    let mut at = first.len();
    for part in parts {
        match got[at..].find(part) {
            Some(found) => at += found + part.len(),
            None => return false,
        }
    }
    got.len() - at >= last.len() && got.ends_with(last)
}

/// True if `path` is the pattern's path or under it; with `exact`, that path alone.
pub fn path_matches(pattern: &str, path: &str, exact: bool) -> bool {
    // `**` takes any number of segments: a last one is the base and everything under it, `exact` or not.
    matches_from(&segments(pattern), &segments(path), exact)
}

/// The pattern's segments from here against the path's: `**` takes any number of them.
fn matches_from(want: &[&str], got: &[&str], exact: bool) -> bool {
    match want.split_first() {
        None => !exact || got.is_empty(),
        Some((&"**", rest)) => (0..=got.len()).any(|i| matches_from(rest, &got[i..], exact)),
        Some((w, rest)) => {
            got.split_first().is_some_and(|(g, more)| segment_matches(w, g) && matches_from(rest, more, exact))
        }
    }
}

/// True if `path` matches one of `rules`.
pub fn matches_any(rules: &[PathRule], path: &str) -> bool {
    rules.iter().any(|r| path_matches(&r.path, path, r.exact))
}

/// Lists from a deploy-time value: comma-separated base paths (`/api,/health`).
pub fn rules_of(value: &str) -> Vec<PathRule> {
    value
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| PathRule { path: p.to_string(), exact: false })
        .collect()
}

/// True if the lists serve `path`: in `include` (when given), and not in `exclude`.
pub fn served(lists: Option<&RouteLists>, path: &str) -> bool {
    let Some(lists) = lists else { return true };
    if let Some(include) = &lists.include
        && !matches_any(include, path)
    {
        return false;
    }
    !lists.exclude.as_deref().is_some_and(|exclude| matches_any(exclude, path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shared_cases() {
        #[derive(serde::Deserialize)]
        struct Case {
            pattern: String,
            path: String,
            #[serde(default)]
            exact: bool,
            matches: bool,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/fixtures/paths.json")).unwrap();
        for c in cases {
            assert_eq!(
                path_matches(&c.pattern, &c.path, c.exact),
                c.matches,
                "{} {} exact={}",
                c.pattern,
                c.path,
                c.exact
            );
        }
    }
}
