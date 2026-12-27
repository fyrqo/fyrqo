//! The request URL, as `new URL(request.url)` gives it.

use crate::js::{Value, thrown};
use std::borrow::Cow;
use std::fmt;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Url {
    /// `http:` or `https:`.
    pub protocol: String,
    /// `example.com:8080`.
    pub host: String,
    /// `/a/b`, with dot segments resolved.
    pub pathname: String,
    /// `?q=1`, or empty.
    pub search: String,
    /// The address ends with a `?` that nothing follows: only its `href` has it.
    bare_query: bool,
}

impl Url {
    /// From a scheme, the `Host` header and the request target.
    pub fn new(scheme: &str, host: &str, target: &str) -> Url {
        // Most targets are written as `new URL()` writes them: only one with a byte it escapes is parsed in full.
        let asked = asks(target);
        let parsed = (asked & REWRITTEN != 0).then(|| escaped(target)).flatten();
        let target = parsed.as_deref().unwrap_or(target);
        let cut = if asked == 0 { None } else { target.split_once('?') };
        let (path, query) = match cut {
            Some((p, q)) => (p, Some(q)),
            None => (target, None),
        };
        // A path alone, as it stays: the most frequent of all.
        let whole = asked == 0 && path.starts_with('/');
        let path = if whole { path } else { path.split('#').next().unwrap_or("/") };
        let protocol = match scheme {
            "http" => "http:".to_string(),
            "https" => "https:".to_string(),
            other => format!("{}:", other.trim_end_matches(':').to_ascii_lowercase()),
        };
        let host = match protocol.as_str() {
            "http:" => host.strip_suffix(":80"),
            "https:" => host.strip_suffix(":443"),
            _ => None,
        }
        .unwrap_or(host);
        Url {
            protocol,
            host: host.to_ascii_lowercase(),
            pathname: if whole { path.to_string() } else { normalize(path).into_owned() },
            search: query.filter(|q| !q.is_empty()).map_or_else(String::new, |q| format!("?{q}")),
            bare_query: query == Some(""),
        }
    }

    /// Parses an absolute `http(s)://host/path?query` URL.
    pub fn parse(href: &str) -> Option<Url> {
        let (scheme, rest) = href.split_once("://")?;
        let end = rest.find(['/', '?']).unwrap_or(rest.len());
        let (host, target) = rest.split_at(end);
        let target = if target.starts_with('/') { target.to_string() } else { format!("/{target}") };
        Some(Url::new(scheme, host, &target))
    }

    pub fn origin(&self) -> String {
        format!("{}//{}", self.protocol, self.host)
    }
    pub fn href(&self) -> String {
        let query = if self.bare_query && self.search.is_empty() { "?" } else { &self.search };
        format!("{}//{}{}{query}", self.protocol, self.host, self.pathname)
    }
    /// The host without its port; an IPv6 address keeps its brackets.
    pub fn hostname(&self) -> &str {
        self.split_host().0
    }
    /// The port as the address names it: empty for the scheme's own.
    pub fn port(&self) -> &str {
        self.split_host().1
    }
    fn split_host(&self) -> (&str, &str) {
        // The colons of `[::1]` are inside its brackets.
        self.host.rsplit_once(':').filter(|(_, port)| !port.ends_with(']')).unwrap_or((&self.host, ""))
    }
    /// A member as JavaScript reads it: `url.pathname`, `url.port`… A request's address has no credentials and no
    /// fragment, so those are empty. `searchParams` is read by name ([`Url::query`]).
    pub fn get(&self, name: &str) -> Value {
        match name {
            "href" => Value::str(self.href()),
            "origin" => Value::str(self.origin()),
            "protocol" => Value::str(self.protocol.as_str()),
            "host" => Value::str(self.host.as_str()),
            "hostname" => Value::str(self.hostname()),
            "port" => Value::str(self.port()),
            "pathname" => Value::str(self.pathname.as_str()),
            "search" => Value::str(self.search.as_str()),
            "hash" | "username" | "password" => Value::str(""),
            _ => Value::Undefined,
        }
    }
    /// As the `URL` compiled TypeScript passes around.
    pub fn to_value(&self) -> Value {
        Value::Url(Arc::new(self.clone()))
    }
    /// `url.searchParams.get(name)`.
    pub fn query(&self, name: &str) -> Option<String> {
        self.pairs().into_iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
    /// The address with the query parameters `names` alone.
    pub(crate) fn named(&self, names: &[String]) -> Url {
        Url { search: named_query(&self.search, names), bare_query: false, ..self.clone() }
    }
    /// Each name and value of the query. Only its first `?` opens it: a second one belongs to a name.
    pub(crate) fn pairs(&self) -> Vec<(String, String)> {
        query_pairs(self.search.strip_prefix('?').unwrap_or(&self.search))
    }
}

/// The path of a request's target as `new URL()` gives it: `/./a` is `/a`.
pub fn pathname(path: &str) -> String {
    path_of(path).into_owned()
}

/// [`pathname`], borrowed where the target has it already.
#[doc(hidden)]
pub fn path_of(path: &str) -> Cow<'_, str> {
    match rewritten(path).then(|| escaped(path)).flatten() {
        Some(escaped) => Cow::Owned(normalize(&escaped).into_owned()),
        None => normalize(path),
    }
}

/// A byte of a path and query that the URL parser writes another way: an escape, or `\` as `/`.
const REWRITTEN: u8 = 1;
/// One that may belong to a dot segment.
const DOTTED: u8 = 2;
/// One that ends the path.
const ENDED: u8 = 4;

/// What each byte may ask for.
const BYTES: [u8; 256] = {
    let mut all = [REWRITTEN; 256];
    let mut byte = b'!';
    while byte <= b'~' {
        all[byte as usize] = match byte {
            b'"' | b'\'' | b'<' | b'>' | b'\\' | b'^' | b'`' | b'{' | b'}' => REWRITTEN,
            b'.' | b'%' => DOTTED,
            b'?' | b'#' => ENDED,
            _ => 0,
        };
        byte += 1;
    }
    all
};

/// Whether the URL parser writes a byte of this path and query another way. Every request comes here.
fn rewritten(target: &str) -> bool {
    asks(target) & REWRITTEN != 0
}

/// What the bytes of `text` ask for, in one pass.
fn asks(text: &str) -> u8 {
    text.bytes().fold(0, |all, byte| all | BYTES[usize::from(byte)])
}

/// `target` with the escapes the URL parser gives it. The host has no part in them. Its dot segments are resolved
/// before: the `url` crate takes `a:` in any path for the drive of a file, and `/a:/..` leads it to `/a:/`.
fn escaped(target: &str) -> Option<String> {
    let (path, rest) = target.split_at(target.find(['?', '#']).unwrap_or(target.len()));
    let slashed = path.replace('\\', "/");
    let path = normalize(&slashed);
    let url = url::Url::parse(&format!("http://h{path}{rest}")).ok()?;
    Some(url[url::Position::BeforePath..url::Position::AfterQuery].to_string())
}

/// `value.searchParams.get(name)` in compiled TypeScript: the first value with that name, or `null`.
pub fn search_param_of(value: &Value, name: &Value) -> crate::Result<Value> {
    match value {
        Value::Url(url) => Ok(url.query(&name.to_js_string()).map_or(Value::Null, Value::str)),
        _ => Err(thrown("TypeError", "`searchParams.get(name)` is read from a URL, and this value is none")),
    }
}

/// `value.searchParams` on its own in compiled TypeScript: an object's member of that name. A URL has no such value
/// here, and says so where it is read rather than give `undefined`.
pub fn search_params_of(value: &Value) -> crate::Result<Value> {
    match value {
        Value::Url(_) => Err(thrown(
            "TypeError",
            "a URL's `searchParams` is read by name in portable code: `url.searchParams.get(name)`",
        )),
        _ => Ok(value.read("searchParams")?),
    }
}

impl fmt::Display for Url {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.href())
    }
}

/// A path that stays on this site as a `Location`: its leading slashes (and backslashes, which
/// browsers read as slashes) collapse to one, so `//evil.example/a` can't be protocol-relative.
pub fn local_path(path: &str) -> String {
    format!("/{}", path.trim_start_matches(['/', '\\']))
}

/// `application/x-www-form-urlencoded` pairs (query strings and form bodies).
pub fn query_pairs(s: &str) -> Vec<(String, String)> {
    s.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            (form_decode(k), form_decode(v))
        })
        .collect()
}

fn form_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while let Some(&b) = bytes.get(i) {
        if b == b'%'
            && let Some(hex) = s.get(i + 1..i + 3)
            && hex.as_bytes()[0].is_ascii_hexdigit()
            && let Ok(value) = u8::from_str_radix(hex, 16)
        {
            out.push(value);
            i += 3;
            continue;
        }
        out.push(if b == b'+' { b' ' } else { b });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Resolves `.` and `..` segments (also percent-encoded ones), like the URL parser.
fn normalize(path: &str) -> Cow<'_, str> {
    let path = if path.starts_with('/') { Cow::Borrowed(path) } else { Cow::Owned(format!("/{path}")) };
    if asks(&path) & DOTTED == 0 {
        return path;
    }
    let mut out: Vec<&str> = Vec::new();
    let mut segments = path[1..].split('/').peekable();
    while let Some(segment) = segments.next() {
        match segment.to_ascii_lowercase().as_str() {
            "." | "%2e" => {}
            ".." | ".%2e" | "%2e." | "%2e%2e" => {
                out.pop();
            }
            _ => {
                out.push(segment);
                continue;
            }
        }
        // A dot segment at the end leaves its slash.
        if segments.peek().is_none() {
            out.push("");
        }
    }
    Cow::Owned(format!("/{}", out.join("/")))
}

/// `URLSearchParams` serialization of pairs.
pub(crate) fn search_params(pairs: &[(String, String)]) -> String {
    let mut out = String::new();
    for (i, (k, v)) in pairs.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        crate::router::form_encode(k, &mut out);
        out.push('=');
        crate::router::form_encode(v, &mut out);
    }
    out
}

/// The query string with the parameters `names` alone, in their order and in one spelling, whatever the visitor sent.
/// The values of a repeated one stay in the order they came in. As `namedQuery` in TS.
pub(crate) fn named_query(search: &str, names: &[String]) -> String {
    let mut sent = query_pairs(search.strip_prefix('?').unwrap_or(search));
    let mut kept = Vec::new();
    for name in names {
        // Taken out, so a name that is listed twice counts once.
        kept.extend(sent.extract_if(.., |(k, _)| k == name));
    }
    if kept.is_empty() { String::new() } else { format!("?{}", search_params(&kept)) }
}

/// `URLSearchParams.set`: the first pair with the name gets the value, the others go.
pub(crate) fn set_param(pairs: &mut Vec<(String, String)>, name: &str, value: &str) {
    match pairs.iter().position(|(k, _)| k == name) {
        Some(i) => {
            pairs[i].1 = value.to_string();
            let mut n = 0;
            pairs.retain(|(k, _)| {
                n += 1;
                n - 1 == i || k != name
            });
        }
        None => pairs.push((name.to_string(), value.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn urls() {
        let u = Url::new("http", "Example.com:80", "/a/./b/../c?x=1&y=a+b%21");
        assert_eq!(u.pathname, "/a/c");
        assert_eq!(form_decode("50%+off%21%FF"), "50% off!�");
        assert_eq!(Url::new("https", "example.com:443", "/").origin(), "https://example.com");
        assert_eq!(u.href(), "http://example.com/a/c?x=1&y=a+b%21");
        assert_eq!(u.origin(), "http://example.com");
        assert_eq!(u.query("y").as_deref(), Some("a b!"));
        assert_eq!(Url::new("https", "h", "/a/..").pathname, "/");
        assert_eq!(Url::new("https", "h", "/a/b/..").pathname, "/a/");
        assert_eq!(Url::parse("https://h.dev/p?q").unwrap().href(), "https://h.dev/p?q");
        assert_eq!(Url::parse("https://h.dev").unwrap().pathname, "/");
        // A `?` that nothing follows is in `href` alone.
        let bare = Url::new("https", "h.dev", "/p?");
        assert_eq!((bare.href().as_str(), bare.search.as_str()), ("https://h.dev/p?", ""));
        assert_eq!(pathname("/a/./b/../c d/%2e"), "/a/c%20d/");
        for (target, path) in [("//.", "//"), ("//%2E", "//"), ("//..", "/"), ("/a//..", "/a/"), ("/../a", "/a")] {
            assert_eq!(pathname(target), path, "{target}");
        }
    }

    #[test]
    fn every_plain_field_reads_as_in_javascript() {
        let fields = |scheme: &str, host: &str| {
            let u = Url::new(scheme, host, "/a/b?q=1");
            ["href", "origin", "protocol", "host", "hostname", "port", "pathname", "search", "hash", "username"]
                .map(|name| u.get(name).as_str().unwrap().to_string())
        };
        assert_eq!(
            fields("http", "Example.com:8080"),
            [
                "http://example.com:8080/a/b?q=1",
                "http://example.com:8080",
                "http:",
                "example.com:8080",
                "example.com",
                "8080",
                "/a/b",
                "?q=1",
                "",
                "",
            ]
        );
        // The scheme's own port is not part of the address, and an IPv6 address keeps its brackets.
        let host = |scheme: &str, host: &str| {
            let u = Url::new(scheme, host, "/");
            [u.host.clone(), u.hostname().to_string(), u.port().to_string()]
        };
        assert_eq!(host("https", "example.com:443"), ["example.com", "example.com", ""]);
        assert_eq!(host("http", "[::1]:3000"), ["[::1]:3000", "[::1]", "3000"]);
        assert_eq!(host("http", "[::1]"), ["[::1]", "[::1]", ""]);
        // `searchParams` is no value: a read by name is `query`.
        assert!(matches!(Url::new("http", "h", "/?a=1").get("searchParams"), Value::Undefined));
    }

    #[test]
    fn only_the_first_question_mark_opens_the_query() {
        let u = Url::new("http", "h.dev", "/p??n=1&m=2?");
        let read = |name: &str| u.query(name);
        assert_eq!((read("n"), read("?n"), read("m")), (None, Some("1".into()), Some("2?".into())));
    }

    #[test]
    fn an_address_is_written_as_new_url_writes_it() {
        // What Bun and Node give for `new URL('http://h.dev' + target)`.
        for (target, pathname, search) in [
            ("/ü/%C3%BC", "/%C3%BC/%C3%BC", ""),
            ("/p?q=ü", "/p", "?q=%C3%BC"),
            ("/a^b", "/a%5Eb", ""),
            ("/a`{b}", "/a%60%7Bb%7D", ""),
            ("/a|b[c]'d", "/a|b[c]'d", ""),
            ("/a\\b", "/a/b", ""),
            ("/a\"<b>", "/a%22%3Cb%3E", ""),
            ("/p?q='x'", "/p", "?q=%27x%27"),
            ("/p?q=\"<x>\"", "/p", "?q=%22%3Cx%3E%22"),
            ("/p?q=a^b{c}`d\\e|f", "/p", "?q=a^b{c}`d\\e|f"),
            ("/a%zz%2fb;c=1~d", "/a%zz%2fb;c=1~d", ""),
            ("/ü/../b?", "/b", ""),
            ("/x/a:\\..", "/x/", ""),
            ("/ü/a:/../b", "/%C3%BC/b", ""),
            ("/a|\\%2e%2e\\b?q=\\..", "/b", "?q=\\.."),
            ("ü", "/%C3%BC", ""),
        ] {
            let u = Url::new("http", "h.dev", target);
            assert_eq!((u.pathname.as_str(), u.search.as_str()), (pathname, search), "{target}");
        }
    }
}
