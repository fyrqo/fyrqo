//! The one path rule every option that names paths uses (route lists, `headers`, `rateLimit`), as
//! `fyrqo/config/paths` has it in TS: the same cases in `tests/fixtures/paths.json` hold both to it.
//!
//! A pattern is a base: `/api` is `/api` and every path under it, by whole segments (never `/apiary`). `/` and
//! `/*` are every path. Elsewhere `*` is any one segment, and inside a segment any run of characters. `**` is any
//! number of segments, none included; at the end it adds nothing to the base (`/api/**` is `/api`). `exact`
//! matches the pattern's own path alone. How a path is escaped makes no difference (`readable`): `/café` is what a
//! browser asks for as `/caf%C3%A9`.

use std::borrow::Cow;

use crate::spec::{PathRule, RouteLists};

/// Trailing slashes do not add a segment. Keep the separators between path components.
fn segments(path: &str) -> Vec<&str> {
    let path = path.trim_end_matches('/');
    if path.is_empty() {
        return Vec::new();
    }
    path.strip_prefix('/').unwrap_or(path).split('/').collect()
}

/// Only the complete rule `/*` aliases the root.
pub(crate) fn rule_segments(pattern: &str) -> Vec<&str> {
    if pattern == "/*" { Vec::new() } else { segments(pattern) }
}

/// One segment against one pattern segment: equal, `*`, or a glob whose `*`s stand for any run of characters.
pub(crate) fn segment_matches(want: &str, got: &str) -> bool {
    if want == "*" {
        return !got.is_empty();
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

/// A path or a pattern as it reads: `/caf%C3%A9` is `/café`, `/users/%40me` is `/users/@me`, as a route gets its
/// params. `%25`, `%2F` and `%2A` stay, because `%`, `/` and `*` mean something else here (`readable` in TS).
pub(crate) fn readable(path: &str) -> Cow<'_, str> {
    if !path.contains('%') {
        return Cow::Borrowed(path);
    }
    let segment = |s: &str| {
        let mut kept = String::with_capacity(s.len() + 8);
        let mut parts = s.split('%');
        kept.push_str(parts.next().unwrap_or_default());
        for part in parts {
            let hex = part.get(..2).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
            match hex.map(str::to_ascii_uppercase).as_deref() {
                None => {
                    kept.push_str("%2525");
                    kept.push_str(part);
                }
                Some(escape @ ("25" | "2F" | "2A")) => {
                    kept.push_str("%25");
                    kept.push_str(escape);
                    kept.push_str(&part[2..]);
                }
                Some(_) => {
                    kept.push('%');
                    kept.push_str(part);
                }
            }
        }
        crate::router::decode_uri_component(&kept).unwrap_or_else(|_| s.to_owned())
    };
    Cow::Owned(path.split('/').map(segment).collect::<Vec<_>>().join("/"))
}

/// `path_matches` for a path that is `readable` already, by its own segments alone (`pathExpression` in TS).
pub(crate) fn reads(pattern: &str, path: &str, exact: bool) -> bool {
    let pattern = readable(pattern);
    let want = rule_segments(&pattern);
    // One slash at the end is the path's own; a second one is an empty segment, which `**` alone takes.
    if exact && path.ends_with("//") && want.last() != Some(&"**") {
        return false;
    }
    // `**` takes any number of segments: a last one is the base and everything under it, `exact` or not.
    matches_from(&want, &segments(path), exact)
}

/// A path as an app reads its param that takes it for a file's: `a%2Fb`, `a\b` and `a//b` are `a/b`, `a%2F../b` is `b`.
/// `None`: it has only one reading.
fn as_file(path: &str) -> Option<String> {
    if !path.contains("%2F") && !path.contains('\\') && !path.contains("//") {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split("%2F").flat_map(|part| part.split(['/', '\\'])) {
        match part {
            ".." => drop(parts.pop()),
            "" | "." => {}
            part => parts.push(part),
        }
    }
    Some(format!("/{}", parts.join("/")))
}

/// True if `path` is the pattern's path or under it; with `exact`, that path alone. However the two are escaped; and
/// what an app may read as a file's path (`as_file`) is under `/files/a` too: `/files//a`.
pub fn path_matches(pattern: &str, path: &str, exact: bool) -> bool {
    // Every path: what the config's own header rules are written for.
    if pattern == "/*" && !exact {
        return true;
    }
    let asked = readable(path);
    reads(pattern, &asked, exact) || as_file(&asked).is_some_and(|file| reads(pattern, &file, exact))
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

/// The paths that the config's rules (`rules`, `headers`, `rateLimit`) match a request by: the one it asked for, and
/// that of the version that answers it (`/v2/users`, for `/users` with a version header). An endpoint keeps the rules
/// written for it, however a request names its version (`pathCovers` in TS).
#[derive(Clone, Copy, Debug)]
pub struct RequestPath<'a> {
    pub asked: &'a str,
    pub versioned: Option<&'a str>,
}

impl RequestPath<'_> {
    /// True if `pattern` covers the request.
    pub fn under(&self, pattern: &str) -> bool {
        let covers = |path: &str| path_matches(pattern, path, false);
        covers(self.asked) || self.versioned.is_some_and(covers)
    }
}

impl<'a> From<&'a str> for RequestPath<'a> {
    fn from(asked: &'a str) -> Self {
        RequestPath { asked, versioned: None }
    }
}

impl<'a> From<&'a String> for RequestPath<'a> {
    fn from(asked: &'a String) -> Self {
        asked.as_str().into()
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
    // `include` opens: an odd spelling brings nothing in that is not under one of its paths as it was asked for.
    if let Some(include) = &lists.include {
        let asked = readable(path);
        if !include.iter().any(|r| reads(&r.path, &asked, r.exact)) {
            return false;
        }
    }
    !lists.exclude.as_deref().is_some_and(|exclude| matches_any(exclude, path))
}

/// What `app.trailingSlash` makes of a request path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Slash {
    /// A 308 to this path.
    Redirect(String),
    /// Routes see this path in its place (the one without the slash).
    Path(String),
}

/// `app.trailingSlash` (`never`, `always` or `ignore`) on a request path, as `trailingSlash` in
/// `fyrqo/config/paths` has it (the same cases in `tests/fixtures/trailing-slash.json`). `always`
/// leaves files (a dot in the last segment) and realtime channels alone; `None` leaves the path as it is.
pub fn trailing_slash(path: &str, mode: &str) -> Option<Slash> {
    if path == "/" {
        return None;
    }
    // A path, never a URL: `//evil.example/a/` must not become a protocol-relative `Location`, so leading slashes
    // (and backslashes) collapse to one.
    let bare = || format!("/{}", path.trim_start_matches(['/', '\\']).trim_end_matches('/'));
    if path.ends_with('/') {
        return Some(if mode == "never" { Slash::Redirect(bare()) } else { Slash::Path(bare()) });
    }
    let file = || path.rsplit('/').next().is_some_and(|last| last.contains('.'));
    (mode == "always" && !file() && !path.starts_with(crate::defaults::CHANNEL_PREFIX))
        .then(|| Slash::Redirect(format!("{}/", bare())))
}

/// A link to a page as it is answered without a redirect: with `always`, `/about?q=1` → `/about/?q=1`. `href` is
/// root-relative, or absolute for a language on a domain of its own (`slashHref` in `fyrqo/config/paths`).
pub(crate) fn slash_href(href: String, mode: &str) -> String {
    if mode != "always" {
        return href;
    }
    let absolute = href.starts_with("http:") || href.starts_with("https:");
    let start = if absolute { href.match_indices('/').nth(2).map_or(href.len(), |(at, _)| at) } else { 0 };
    let end = href[start..].find(['?', '#']).map_or(href.len(), |at| start + at);
    let path = if start == end { "/" } else { &href[start..end] };
    match trailing_slash(path, mode) {
        Some(Slash::Redirect(to)) => format!("{}{to}{}", &href[..start], &href[end..]),
        _ => href,
    }
}

/// Normalize equivalent URL spellings without decoding reserved separators.
pub fn normalized_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    let mut rest = path;
    while let Some((prefix, tail)) = rest.split_once('%') {
        out.push_str(prefix);
        if let Some(hex) = tail.get(..2)
            && hex.bytes().all(|b| b.is_ascii_hexdigit())
            && let Ok(b) = u8::from_str_radix(hex, 16)
        {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                out.push(char::from(b));
            } else {
                out.push('%');
                out.push_str(&hex.to_ascii_uppercase());
            }
            rest = &tail[2..];
        } else {
            out.push('%');
            rest = tail;
        }
    }
    out.push_str(rest);
    out
}

/// The path route rules and versions match: `path` without the trailing slash `trailing_slash` takes off (or
/// redirects away from), so `/api/` and `/api` get the same rules.
pub fn canonical_path(path: &str, mode: &str) -> String {
    let path = normalized_path(path);
    match trailing_slash(&path, mode) {
        Some(Slash::Path(p)) => p,
        Some(Slash::Redirect(p)) if path.ends_with('/') => p,
        _ => path,
    }
}

/// What the app knows of a prerendered page, told to a server before it sends the page's file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PageFile {
    /// The path routes, lists and header rules know the page by: without a locale or a translated segment.
    pub path: String,
    /// The reader's language, when its file is another one beside the page's (`about.es.html`).
    pub locale: Option<String>,
    /// The request headers that language depends on (`Vary`).
    pub vary: Vec<&'static str>,
    /// One reader's answer, which no cache keeps: `i18n.neutralPaths` and `persistCountry` ask for it.
    pub no_store: bool,
}

/// The address the build named a file after (`router::file_for` the other way round, `builtAddress` in TS), escaped as
/// a browser does it: `/über` → `/%C3%BCber`, and `/a%3Ab` stays as it is.
pub fn built_address(file: &str) -> String {
    let bytes = file.as_bytes();
    let mut out = String::with_capacity(file.len());
    for (at, &b) in bytes.iter().enumerate() {
        let plain = match b {
            // An escape the name kept.
            b'%' => {
                bytes.get(at + 1..at + 3).is_some_and(|hex| hex.iter().all(|h| matches!(h, b'0'..=b'9' | b'A'..=b'F')))
            }
            _ => b.is_ascii_graphic() && !b"\"#<>?\\^`{}".contains(&b),
        };
        if plain {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The app's `trailingSlash`, or the default.
pub fn slash_mode(mode: Option<crate::spec::TrailingSlash>) -> &'static str {
    mode.map_or(crate::defaults::TRAILING_SLASH, crate::spec::TrailingSlash::as_str)
}

/// What this deployment serves of the app: `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` as `env` has them.
pub fn deployed(env: &dyn Fn(&str) -> Option<String>) -> Option<crate::spec::RouteLists> {
    use crate::defaults as d;
    let list = |name: &str| env(name).map(|v| rules_of(&v)).filter(|v| !v.is_empty());
    let (include, exclude) = (list(d::ENV_ROUTES_INCLUDE), list(d::ENV_ROUTES_EXCLUDE));
    (include.is_some() || exclude.is_some()).then_some(crate::spec::RouteLists { include, exclude })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_route(route: &str, pattern: &str, exact: bool, some: bool, all: bool) {
        let matcher = crate::router::Matcher::new([(route.to_owned(), ())]);
        let rules = || Some(vec![PathRule { path: pattern.to_owned(), exact }]);
        let include = RouteLists { include: rules(), exclude: None };
        let exclude = RouteLists { include: None, exclude: rules() };
        assert_eq!(matcher.any_selected(&[Some(&include)], |_| true), some, "include {pattern} on {route}");
        assert_eq!(matcher.any_selected(&[Some(&exclude)], |_| true), !all, "exclude {pattern} on {route}");
    }

    #[test]
    fn dynamic_route_filters() {
        #[derive(serde::Deserialize)]
        struct Case {
            route: String,
            pattern: String,
            #[serde(default)]
            exact: bool,
            some: bool,
            all: bool,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/fixtures/route-filters.json")).unwrap();
        for c in cases {
            check_route(&c.route, &c.pattern, c.exact, c.some, c.all);
        }
    }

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
            // Only canonical paths can also be route declarations. Repeated separators occur
            // in incoming URLs and cannot name nested route folders.
            if !c.path.contains("//") {
                check_route(&c.path, &c.pattern, c.exact, c.matches, c.matches);
            }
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

    #[test]
    fn the_shared_cases_of_escaped_paths() {
        #[derive(serde::Deserialize)]
        struct Case {
            pattern: String,
            path: String,
            #[serde(default)]
            exact: bool,
            matches: bool,
            included: Option<bool>,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/fixtures/encoded-paths.json")).unwrap();
        for c in cases {
            let at = format!("{} {} exact={}", c.pattern, c.path, c.exact);
            let rules = || Some(vec![PathRule { path: c.pattern.clone(), exact: c.exact }]);
            let include = RouteLists { include: rules(), exclude: None };
            let exclude = RouteLists { include: None, exclude: rules() };
            assert_eq!(path_matches(&c.pattern, &c.path, c.exact), c.matches, "{at}");
            assert_eq!(served(Some(&include), &c.path), c.included.unwrap_or(c.matches), "include {at}");
            assert_eq!(served(Some(&exclude), &c.path), !c.matches, "exclude {at}");
        }
        // A folder's name in the address is escaped, a rule of the config is written like the folder.
        check_route("/caf%C3%A9/menu", "/café", false, true, true);
        check_route("/caf%C3%A9/[dish]", "/café/*", false, true, true);
    }

    #[test]
    fn the_shared_trailing_slash_cases() {
        #[derive(serde::Deserialize)]
        struct Case {
            path: String,
            mode: String,
            out: Option<serde_json::Value>,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../tests/fixtures/trailing-slash.json")).unwrap();
        for c in cases {
            let want = c.out.map(|o| match (o.get("redirect"), o.get("path")) {
                (Some(r), _) => Slash::Redirect(r.as_str().unwrap_or_default().to_string()),
                (_, p) => Slash::Path(p.and_then(|p| p.as_str()).unwrap_or_default().to_string()),
            });
            assert_eq!(trailing_slash(&c.path, &c.mode), want, "{} {}", c.path, c.mode);
        }
    }
}
