//! Route matching, identical to `@fyrqo/router` (`match.ts`): `/blog/[slug]`, optional
//! `/[[lang]]/about`, rest `/docs/[...path]`; static segments beat params beat rest params.

use indexmap::IndexMap;
use regex_lite::Regex;
use std::cmp::Ordering;

/// Route params in pattern order.
pub type Params = IndexMap<String, String>;

#[derive(Debug)]
struct Compiled {
    regex: Regex,
    keys: Vec<String>,
    score: Vec<f64>,
    optional: Vec<String>,
}

/// A segment pattern kind.
fn segment(seg: &str) -> (Option<&str>, f64, &'static str) {
    let word = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if let Some(k) = seg.strip_prefix("[...").and_then(|s| s.strip_suffix(']')).filter(|k| word(k)) {
        return (Some(k), 1.0, "(?:/(.*))?");
    }
    if let Some(k) = seg.strip_prefix("[[").and_then(|s| s.strip_suffix("]]")).filter(|k| word(k)) {
        return (Some(k), 1.5, "(?:/([^/]+))?");
    }
    if let Some(k) = seg.strip_prefix('[').and_then(|s| s.strip_suffix(']')).filter(|k| word(k)) {
        return (Some(k), 2.0, "/([^/]+)");
    }
    (None, 3.0, "")
}

fn compile(pattern: &str) -> Compiled {
    let mut keys = Vec::new();
    let mut score = Vec::new();
    let mut optional = Vec::new();
    let mut source = String::from("^");
    for seg in pattern.split('/').filter(|s| !s.is_empty()) {
        match segment(seg) {
            (Some(key), s, re) => {
                keys.push(key.to_string());
                if (s - 1.5).abs() < f64::EPSILON {
                    optional.push(key.to_string());
                }
                score.push(s);
                source.push_str(re);
            }
            (None, s, _) => {
                score.push(s);
                source.push('/');
                source.push_str(&regex_lite::escape(seg));
            }
        }
    }
    source.push_str("/?$");
    Compiled { regex: Regex::new(&source).expect("route pattern"), keys, score, optional }
}

fn compare(a: &[f64], b: &[f64]) -> Ordering {
    for i in 0..a.len().max(b.len()) {
        let d = b.get(i).copied().unwrap_or(0.0) - a.get(i).copied().unwrap_or(0.0);
        if d != 0.0 {
            return if d > 0.0 { Ordering::Greater } else { Ordering::Less };
        }
    }
    b.len().cmp(&a.len())
}

/// A malformed percent-encoding in the path (`decodeURIComponent` throws `URIError`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MalformedUri;

/// `decodeURIComponent`.
pub fn decode_uri_component(s: &str) -> Result<String, MalformedUri> {
    if !s.contains('%') {
        return Ok(s.to_string());
    }
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    let hex = |c: u8| (c as char).to_digit(16).map(|d| u8::try_from(d).unwrap_or(0));
    while i < b.len() {
        if b[i] == b'%' {
            let (Some(h), Some(l)) = (b.get(i + 1).and_then(|&c| hex(c)), b.get(i + 2).and_then(|&c| hex(c))) else {
                return Err(MalformedUri);
            };
            out.push(h * 16 + l);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| MalformedUri)
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Matches pathnames against a set of route patterns. `T` is whatever a route carries.
#[derive(Debug)]
pub struct Matcher<T> {
    routes: Vec<(Compiled, T)>,
}

impl<T> Matcher<T> {
    pub fn new(routes: impl IntoIterator<Item = (String, T)>) -> Self {
        let mut routes: Vec<(Compiled, T)> = routes.into_iter().map(|(p, t)| (compile(&p), t)).collect();
        // Stable, like Array.prototype.sort.
        routes.sort_by(|a, b| compare(&a.0.score, &b.0.score));
        Matcher { routes }
    }

    /// The best route for `pathname` and its decoded params.
    pub fn find(&self, pathname: &str) -> Result<Option<(&T, Params)>, MalformedUri> {
        for (c, value) in &self.routes {
            let Some(m) = c.regex.captures(pathname) else { continue };
            let mut params = Params::new();
            for (i, key) in c.keys.iter().enumerate() {
                match m.get(i + 1) {
                    Some(v) => {
                        params.insert(key.clone(), decode_uri_component(v.as_str())?);
                    }
                    // A missing optional segment is left out; a missing rest param is ''.
                    None if !c.optional.contains(key) => {
                        params.insert(key.clone(), String::new());
                    }
                    None => {}
                }
            }
            return Ok(Some((value, params)));
        }
        Ok(None)
    }
}

/// Fills a pattern with params: `/blog/[slug]` + `{ slug: 'a' }` → `/blog/a`.
pub fn build_path(pattern: &str, params: &Params) -> Result<String, String> {
    let mut out = String::new();
    for seg in pattern.split('/').filter(|s| !s.is_empty()) {
        match segment(seg) {
            (Some(key), s, _) if (s - 1.5).abs() < f64::EPSILON => {
                if let Some(v) = params.get(key).filter(|v| !v.is_empty()) {
                    out.push('/');
                    out.push_str(&encode_uri_component(v));
                }
            }
            (Some(key), _, _) => {
                let v = params.get(key).ok_or_else(|| format!("Missing param \"{key}\" for {pattern}"))?;
                out.push('/');
                out.push_str(&v.split('/').map(encode_uri_component).collect::<Vec<_>>().join("/"));
            }
            (None, _, _) => {
                out.push('/');
                out.push_str(seg);
            }
        }
    }
    let trimmed = out.trim_end_matches('/');
    Ok(if trimmed.is_empty() { "/".into() } else { trimmed.into() })
}

/// "This pathname is inside the folder with this pattern."
pub struct PrefixMatcher(Regex);

impl PrefixMatcher {
    pub fn new(pattern: &str) -> Self {
        let source = compile(pattern).regex.as_str().to_string();
        let source = source.strip_suffix("/?$").map_or(source.clone(), |s| format!("{s}(?:/|$)"));
        PrefixMatcher(Regex::new(&source).expect("prefix pattern"))
    }
    pub fn test(&self, pathname: &str) -> bool {
        self.0.is_match(pathname)
    }
}

/// The file a prerendered URL is written to: `/` → `index.html`, `/about` → `about.html`.
pub fn file_for(path: &str, is_page: bool) -> String {
    if path == "/" {
        return "index.html".into();
    }
    let clean = path.strip_prefix('/').unwrap_or(path);
    if is_page { format!("{clean}.html") } else { clean.into() }
}
