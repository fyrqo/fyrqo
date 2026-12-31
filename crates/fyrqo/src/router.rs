//! Route matching, identical to `@fyrqo/router` (`match.ts`): `/blog/[slug]`, optional
//! `/[[lang]]/about`, rest `/docs/[...path]`; static segments beat params beat rest params.

#[cfg(any(feature = "renderer", test))]
use crate::spec::{PathRule, RouteLists};
use indexmap::IndexMap;
use std::cmp::Ordering;

/// Route params in pattern order.
pub type Params = IndexMap<String, String>;

#[derive(Debug)]
struct Compiled {
    parts: Vec<Part>,
    keys: Vec<String>,
    score: Vec<f64>,
    /// For each key, its segment's index in `score`.
    slots: Vec<usize>,
    optional: Vec<String>,
}

/// A folder's name, or a path, as a request has it: `/café` → `/caf%C3%A9`. Escapes that are there stay.
pub(crate) fn static_path(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for &b in seg.as_bytes() {
        if b.is_ascii_graphic() && !matches!(b, b'#' | b'?') {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A segment pattern kind: its param, score and part. The TS router compiles the same parts to a regex
/// (`/([^/]+)`, `(?:/([^/]+))?`, `(?:/(.*))?`); here they are matched directly (`match_parts`).
fn segment(seg: &str) -> (Option<&str>, f64, Part) {
    let word = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if let Some(k) = seg.strip_prefix("[...").and_then(|s| s.strip_suffix(']')).filter(|k| word(k)) {
        return (Some(k), 1.0, Part::Rest);
    }
    if let Some(k) = seg.strip_prefix("[[").and_then(|s| s.strip_suffix("]]")).filter(|k| word(k)) {
        return (Some(k), 1.5, Part::Optional);
    }
    if let Some(k) = seg.strip_prefix('[').and_then(|s| s.strip_suffix(']')).filter(|k| word(k)) {
        return (Some(k), 2.0, Part::Param);
    }
    (None, 3.0, Part::Static(static_path(seg)))
}

/// One segment of a route pattern.
#[derive(Debug, Clone, PartialEq)]
enum Part {
    /// `/about`: this text, exactly.
    Static(String),
    /// `/[slug]`: one segment that is not empty.
    Param,
    /// `/[[lang]]`: one segment, or none.
    Optional,
    /// `/[...path]`: the rest of the path (it may be empty, or have slashes), or none.
    Rest,
}

/// Where each param's text is in the path (`None`: its optional or rest segment was left out).
type Spans = Vec<Option<(usize, usize)>>;

/// How a match may end: at the end of the path (a route), or at a segment boundary (a folder prefix).
#[derive(Clone, Copy, PartialEq)]
enum End {
    Path,
    Boundary,
}

/// A JavaScript line terminator, which `.` in the TS router's `(.*)` doesn't match.
fn is_line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// The first match the TS router's regex would find: the same order of tries (a segment is taken before it is left
/// out, a longer rest before a shorter), without a regex. Each part starts with `/`, so a param takes its whole
/// segment and only optional and rest parts ever try twice.
fn match_parts(parts: &[Part], path: &str, at: usize, end: End, spans: &mut Spans) -> bool {
    let Some((part, more)) = parts.split_first() else {
        let left = &path[at..];
        return match end {
            End::Path => left.is_empty() || left == "/",
            End::Boundary => left.is_empty() || left.starts_with('/'),
        };
    };
    let Some(after) = path[at..].strip_prefix('/') else {
        return matches!(part, Part::Optional | Part::Rest) && skip(more, path, at, end, spans);
    };
    let from = at + 1;
    match part {
        Part::Static(text) => {
            after.starts_with(text.as_str()) && match_parts(more, path, from + text.len(), end, spans)
        }
        Part::Param | Part::Optional => {
            let len = after.find('/').unwrap_or(after.len());
            let taken = len > 0 && {
                spans.push(Some((from, from + len)));
                match_parts(more, path, from + len, end, spans) || {
                    spans.pop();
                    false
                }
            };
            taken || (*part == Part::Optional && skip(more, path, at, end, spans))
        }
        Part::Rest => {
            let max = after.find(is_line_end).unwrap_or(after.len());
            // Longest first, as `.*` backtracks; each length ends on a character boundary.
            let lengths = after[..max].char_indices().map(|(i, _)| i).chain([max]).rev();
            for len in lengths {
                spans.push(Some((from, from + len)));
                if match_parts(more, path, from + len, end, spans) {
                    return true;
                }
                spans.pop();
            }
            skip(more, path, at, end, spans)
        }
    }
}

/// Leaves an optional or rest part out, and matches the rest.
fn skip(more: &[Part], path: &str, at: usize, end: End, spans: &mut Spans) -> bool {
    spans.push(None);
    match_parts(more, path, at, end, spans) || {
        spans.pop();
        false
    }
}

fn compile(pattern: &str) -> Compiled {
    let mut keys = Vec::new();
    let mut score = Vec::new();
    let mut optional = Vec::new();
    let mut slots = Vec::new();
    let mut parts = Vec::new();
    for seg in pattern.split('/').filter(|s| !s.is_empty()) {
        let (key, s, part) = segment(seg);
        if let Some(key) = key {
            slots.push(score.len());
            keys.push(key.to_string());
            if part == Part::Optional {
                optional.push(key.to_string());
            }
        }
        score.push(s);
        parts.push(part);
    }
    Compiled { parts, keys, score, slots, optional }
}

impl Compiled {
    /// As in config/paths.ts, an include needs one possible URL. An exclusion needs to cover
    /// the entire route. Matching the pattern text itself would treat `[slug]` as a literal.
    #[cfg(any(feature = "renderer", test))]
    fn selected(&self, lists: &RouteLists) -> bool {
        lists.include.as_ref().is_none_or(|rules| rules.iter().any(|r| self.matches_rule(r, false)))
            && !lists.exclude.as_ref().is_some_and(|rules| rules.iter().any(|r| self.matches_rule(r, true)))
    }

    /// Compare suffixes from right to left. Only keep the current row and the next rule
    /// segment's row, including for consecutive optional parameters and double stars.
    #[cfg(any(feature = "renderer", test))]
    fn matches_rule(&self, rule: &PathRule, cover: bool) -> bool {
        let n = self.parts.len();
        let mut after = vec![!rule.exact; n + 1];
        after[n] = true;
        if rule.exact && !cover {
            for j in (0..n).rev() {
                after[j] = after[j + 1] && matches!(self.parts[j], Part::Optional | Part::Rest);
            }
        }
        let mut row = vec![false; n + 1];
        let path = crate::paths::readable(&rule.path);
        for want in crate::paths::rule_segments(&path).into_iter().rev() {
            row[n] = want == "**" && after[n];
            for j in (0..n).rev() {
                let skip = row[j + 1];
                let consume = after[j + 1];
                row[j] = match &self.parts[j] {
                    _ if want == "**" => after[j] || skip,
                    Part::Static(s) => consume && crate::paths::segment_matches(want, &crate::paths::readable(s)),
                    Part::Param => consume && (!cover || want == "*"),
                    Part::Optional if cover => skip && consume && want == "*",
                    Part::Optional => skip || consume,
                    Part::Rest => !cover && (after[j] || skip),
                };
            }
            std::mem::swap(&mut after, &mut row);
        }
        after[0]
    }

    /// Where each param is in `path`, if the route matches it (to its end, or to a segment boundary).
    fn spans(&self, path: &str, end: End) -> Option<Spans> {
        let mut spans = Vec::with_capacity(self.keys.len());
        match_parts(&self.parts, path, 0, end, &mut spans).then_some(spans)
    }
}

/// Substitute literal segments only. Captures are raw slices, so encoded slashes remain encoded.
pub(crate) fn rewrite_pattern(path: &str, from: &str, to: &str) -> Option<String> {
    let mut values = compile(from).spans(path, End::Path)?.into_iter();
    let mut out = String::with_capacity(path.len());
    for seg in to.split('/').filter(|s| !s.is_empty()) {
        let part = if segment(seg).0.is_some() {
            let Some(value) = text(path, values.next()?) else { continue };
            value
        } else {
            seg
        };
        out.push('/');
        out.push_str(part);
    }
    if path.ends_with('/') && !out.ends_with('/') {
        out.push('/');
    }
    Some(out)
}

/// A param's text: `None` when its segment was left out.
fn text(path: &str, span: Option<(usize, usize)>) -> Option<&str> {
    span.map(|(from, to)| &path[from..to])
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
    decode_uri_with(s, b"")
}

/// The text of `s`, where the signs `kept` that it has as `%2F` stay as they are.
pub(crate) fn decode_uri_with(s: &str, kept: &[u8]) -> Result<String, MalformedUri> {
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
            let byte = h * 16 + l;
            if kept.contains(&byte) {
                out.extend_from_slice(&b[i..i + 3]);
            } else {
                out.push(byte);
            }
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
    encode_uri_with(s, b"")
}

/// `s` as a part of an address, in which the signs `kept` stay as they are too.
pub(crate) fn encode_uri_with(s: &str, kept: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) || kept.contains(&b) {
            out.push(char::from(b));
        } else {
            out.push('%');
            out.push(char::from(DIGITS[usize::from(b >> 4)]));
            out.push(char::from(DIGITS[usize::from(b & 15)]));
        }
    }
    out
}

/// Matches pathnames against a set of route patterns. `T` is whatever a route carries.
#[derive(Debug)]
pub struct Matcher<T> {
    routes: Vec<(Compiled, T)>,
    /// The addresses of routes without a param in their order, each with its place in `routes`: such a request is
    /// looked up, whatever the number of routes.
    exact: Vec<(String, usize)>,
}

impl<T> Matcher<T> {
    /// Every value, in match order.
    pub fn values(&self) -> impl Iterator<Item = &T> {
        self.routes.iter().map(|(_, t)| t)
    }

    /// The addresses of the routes without a param, each with its value.
    pub(crate) fn addresses(&self) -> impl Iterator<Item = (&str, &T)> {
        self.exact.iter().map(|(address, at)| (address.as_str(), &self.routes[*at].1))
    }

    pub fn new(routes: impl IntoIterator<Item = (String, T)>) -> Self {
        let mut addresses = Vec::new();
        let compiled = |(pattern, value): (String, T)| {
            addresses.extend(build_path(&pattern, &Params::new()));
            (compile(&pattern), value)
        };
        let mut routes: Vec<(Compiled, T)> = routes.into_iter().map(compiled).collect();
        // Stable, like Array.prototype.sort.
        routes.sort_by(|a, b| compare(&a.0.score, &b.0.score));
        let mut all = Matcher { routes, exact: Vec::new() };
        for address in addresses {
            // Only where a search ends at that very route, and gives nothing else.
            if let Ok(Some((at, params))) = all.search(&address)
                && all.routes[at].0.keys.is_empty()
                && params.is_empty()
            {
                all.exact.push((address, at));
            }
        }
        all.exact.sort();
        all.exact.dedup();
        all
    }

    /// Whether any selected route passes `test`, using its already compiled parameters.
    #[cfg(any(feature = "renderer", test))]
    pub(crate) fn any_selected(&self, lists: &[Option<&RouteLists>], test: impl Fn(&T) -> bool) -> bool {
        self.routes.iter().any(|(c, t)| test(t) && lists.iter().flatten().all(|rules| c.selected(rules)))
    }

    /// The best route for `pathname` and its decoded params.
    pub fn find(&self, pathname: &str) -> Result<Option<(&T, Params)>, MalformedUri> {
        let found = match self.exact.binary_search_by(|(address, _)| address.as_str().cmp(pathname)) {
            Ok(known) => Some((self.exact[known].1, Params::new())),
            Err(_) => self.search(pathname)?,
        };
        Ok(found.map(|(at, params)| (&self.routes[at].1, params)))
    }

    /// The place of the best route in `routes`, one after the other.
    fn search(&self, pathname: &str) -> Result<Option<(usize, Params)>, MalformedUri> {
        let filled = |m: &Spans, i: usize| m[i].is_some_and(|(from, to)| to > from);
        for (at, (c, _)) in self.routes.iter().enumerate() {
            let Some(m) = c.spans(pathname, End::Path) else { continue };
            // An optional or rest segment that matched nothing: the route without it (`/catalog`
            // for `/catalog/[...path]`) is an exact match for this URL, and wins when it exists.
            let empty: Vec<usize> =
                c.slots.iter().enumerate().filter(|&(i, _)| !filled(&m, i)).map(|(_, &s)| s).collect();
            if !empty.is_empty() {
                let exact: Vec<f64> =
                    c.score.iter().enumerate().filter(|(i, _)| !empty.contains(i)).map(|(_, &s)| s).collect();
                for (other, (d, _)) in self.routes.iter().enumerate().skip(at + 1) {
                    if compare(&d.score, &exact) != Ordering::Equal {
                        continue;
                    }
                    if let Some(n) = d.spans(pathname, End::Path).filter(|n| (0..d.slots.len()).all(|i| filled(n, i))) {
                        return Ok(Some((other, params(d, pathname, &n)?)));
                    }
                }
            }
            return Ok(Some((at, params(c, pathname, &m)?)));
        }
        Ok(None)
    }
}

/// The decoded params of a match.
fn params(c: &Compiled, path: &str, m: &Spans) -> Result<Params, MalformedUri> {
    let mut params = Params::new();
    for (i, key) in c.keys.iter().enumerate() {
        match text(path, m[i]) {
            Some(v) => {
                params.insert(key.clone(), decode_uri_component(v)?);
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
                out.push_str(&static_path(seg));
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

/// A link as `app.trailingSlash: 'always'` serves it: `/about?q=1` becomes `/about/?q=1`.
///
/// ```
/// use fyrqo::router::closed;
/// assert_eq!(closed("/about?q=1#a".into()), "/about/?q=1#a");
/// assert_eq!(closed("/".into()), "/");
/// ```
pub fn closed(href: String) -> String {
    crate::paths::slash_href(href, "always")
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
pub struct PrefixMatcher(Compiled);

impl PrefixMatcher {
    pub fn new(pattern: &str) -> Self {
        PrefixMatcher(compile(pattern))
    }
    pub fn test(&self, pathname: &str) -> bool {
        self.0.spans(pathname, End::Boundary).is_some()
    }
    /// The folder's params at a pathname inside it. `None` outside it, or when one has a malformed escape.
    #[cfg(feature = "renderer")]
    pub(crate) fn params(&self, pathname: &str) -> Option<Params> {
        params(&self.0, pathname, &self.0.spans(pathname, End::Boundary)?).ok()
    }
    /// The folder's params, out of those of a route in it.
    #[cfg(feature = "renderer")]
    pub(crate) fn of(&self, route: &Params) -> Params {
        route.iter().filter(|(key, _)| self.0.keys.contains(key)).map(|(k, v)| (k.clone(), v.clone())).collect()
    }
}

/// The file a prerendered URL is written to, as `fileFor` has it in TS: `/` → `index.html`, `/about` → `about.html`.
/// The name is the decoded address, as file servers look for it (`/%C3%BCber` → `über.html`); only a character that
/// can't be in a file name everywhere keeps its escape (`/a%3Ab` → `a%3Ab.html`).
pub fn file_for(path: &str, is_page: bool) -> String {
    if path == "/" {
        return "index.html".into();
    }
    let clean = path.strip_prefix('/').unwrap_or(path);
    let file = if is_page { format!("{clean}.html") } else { clean.into() };
    file_name(&file).unwrap_or(file)
}

/// `file` with the escapes decoded that a file name can hold; `None` when they are not UTF-8.
fn file_name(file: &str) -> Option<String> {
    let raw = file.as_bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    // For each decoded byte, whether it was escaped.
    let mut escaped = Vec::with_capacity(raw.len());
    let mut at = 0;
    while let Some(&b) = raw.get(at) {
        let code = file.get(at + 1..at + 3).filter(|hex| b == b'%' && hex.bytes().all(|h| h.is_ascii_hexdigit()));
        let decoded = code.and_then(|hex| u8::from_str_radix(hex, 16).ok());
        bytes.push(decoded.unwrap_or(b));
        escaped.push(decoded.is_some());
        at += if decoded.is_some() { 3 } else { 1 };
    }
    let text = String::from_utf8(bytes).ok()?;
    let mut out = String::with_capacity(file.len());
    for (at, c) in text.char_indices() {
        let hex = |n: usize| text.as_bytes().get(at + n).is_some_and(u8::is_ascii_hexdigit);
        // What Windows or a host refuses in a name, `/` and `.` (another folder), a `%` that would read as an escape.
        let refused = c.is_ascii_control() || "\"#*./:<>?\\|".contains(c) || (c == '%' && hex(1) && hex(2));
        if escaped[at] && refused {
            out.push_str(&format!("%{:02X}", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    // Windows takes a space off the end of a name.
    let out = out.replace(" /", "%20/");
    Some(match out.strip_suffix(' ') {
        Some(start) => format!("{start}%20"),
        None => out,
    })
}
