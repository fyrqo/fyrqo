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
    /// For each key, its segment's index in `score`.
    slots: Vec<usize>,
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
    let mut slots = Vec::new();
    let mut source = String::from("^");
    for seg in pattern.split('/').filter(|s| !s.is_empty()) {
        match segment(seg) {
            (Some(key), s, re) => {
                slots.push(score.len());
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
    Compiled { regex: Regex::new(&source).expect("route pattern"), keys, score, slots, optional }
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
        let filled = |m: &regex_lite::Captures<'_>, i: usize| m.get(i + 1).is_some_and(|v| !v.as_str().is_empty());
        for (at, (c, value)) in self.routes.iter().enumerate() {
            let Some(m) = c.regex.captures(pathname) else { continue };
            // An optional or rest segment that matched nothing: the route without it (`/catalog`
            // for `/catalog/[...path]`) is an exact match for this URL, and wins when it exists.
            let empty: Vec<usize> =
                c.slots.iter().enumerate().filter(|&(i, _)| !filled(&m, i)).map(|(_, &s)| s).collect();
            if !empty.is_empty() {
                let exact: Vec<f64> =
                    c.score.iter().enumerate().filter(|(i, _)| !empty.contains(i)).map(|(_, &s)| s).collect();
                for (d, other) in &self.routes[at + 1..] {
                    if compare(&d.score, &exact) != Ordering::Equal {
                        continue;
                    }
                    if let Some(n) = d.regex.captures(pathname).filter(|n| (0..d.slots.len()).all(|i| filled(n, i))) {
                        return Ok(Some((other, params(d, &n)?)));
                    }
                }
            }
            return Ok(Some((value, params(c, &m)?)));
        }
        Ok(None)
    }
}

/// The decoded params of a match.
fn params(c: &Compiled, m: &regex_lite::Captures<'_>) -> Result<Params, MalformedUri> {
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
    Ok(params)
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
            (Some(key), s, _) => {
                let v = params.get(key).ok_or_else(|| format!("Missing param \"{key}\" for {pattern}"))?;
                out.push('/');
                // `[id]` is one segment, so its slashes are data (`%2F`); `[...rest]` keeps its separators.
                if (s - 1.0).abs() < f64::EPSILON {
                    out.push_str(&v.split('/').map(encode_uri_component).collect::<Vec<_>>().join("/"));
                } else {
                    out.push_str(&encode_uri_component(v));
                }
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

/// `application/x-www-form-urlencoded` byte serialization, as `URLSearchParams` writes it.
pub(crate) fn form_encode(s: &str, out: &mut String) {
    for &b in s.as_bytes() {
        match b {
            b' ' => out.push('+'),
            b'*' | b'-' | b'.' | b'_' => out.push(char::from(b)),
            _ if b.is_ascii_alphanumeric() => out.push(char::from(b)),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
}

/// `?a=1&b=2` (the `URLSearchParams` encoding), or `""` when nothing is set. Arrays repeat the
/// key; `undefined` and `null` are left out. The same as `searchString` in `@fyrqo/router`.
pub fn search_string(search: &crate::Value) -> String {
    use crate::Value;
    let mut out = String::new();
    let mut add = |k: &str, v: &Value| {
        if matches!(v, Value::Undefined | Value::Null) {
            return;
        }
        out.push(if out.is_empty() { '?' } else { '&' });
        form_encode(k, &mut out);
        out.push('=');
        form_encode(&v.to_js_string(), &mut out);
    };
    for (k, v) in search.entries() {
        match &v {
            Value::Array(items) => items.iter().for_each(|x| add(&k, x)),
            _ => add(&k, &v),
        }
    }
    out
}

/// `href(route, params, { search, hash })`: [`build_path`] plus the query string and the
/// fragment, the same string `href` in `@fyrqo/router` returns.
pub fn href(route: &crate::Value, params: &crate::Value, options: &crate::Value) -> crate::Result<String> {
    use crate::Value;
    let mut p = Params::new();
    for (k, v) in params.entries() {
        if !matches!(v, Value::Undefined | Value::Null) {
            p.insert(k, v.to_js_string());
        }
    }
    let mut out = build_path(&route.to_js_string(), &p).map_err(crate::other)?;
    out.push_str(&search_string(&options.get("search")));
    let hash = options.get("hash");
    if hash.truthy() {
        let h = hash.to_js_string();
        out.push('#');
        out.push_str(h.strip_prefix('#').unwrap_or(&h));
    }
    Ok(out)
}

/// A route id as a type: `fyrqo sync` writes one per route to `.fyrqo/rust/routes.rs`
/// (`fyrqo::routes!()`), so a misspelled route is a compile error and params are a struct.
pub trait Route: 'static {
    /// The route id: its pattern (`/blog/[slug]`).
    const ID: &'static str;
    /// The params, deserialized from the matched path.
    type Params: serde::de::DeserializeOwned + Send + 'static;

    /// This request's params as [`Route::Params`].
    fn params(ctx: &crate::Ctx) -> crate::Result<Self::Params> {
        let map: serde_json::Map<String, serde_json::Value> =
            ctx.params.iter().map(|(k, v)| (k.clone(), serde_json::Value::String(v.clone()))).collect();
        serde_json::from_value(serde_json::Value::Object(map))
            .map_err(|e| crate::other(format!("params of {}: {e}", Self::ID)))
    }
}

/// A route's path from its generated `href` (all required params given, so it cannot fail).
#[doc(hidden)]
pub fn route_path(pattern: &str, params: &[(&str, Option<&str>)]) -> String {
    let p: Params = params.iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v.to_string()))).collect();
    build_path(pattern, &p).unwrap_or_else(|e| panic!("{pattern}: {e}"))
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
