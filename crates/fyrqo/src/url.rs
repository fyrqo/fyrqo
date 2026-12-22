//! The request URL, as `new URL(request.url)` gives it.

use std::fmt;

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
}

impl Url {
    /// From a scheme, the `Host` header and the request target.
    pub fn new(scheme: &str, host: &str, target: &str) -> Url {
        let (path, query) = match target.split_once('?') {
            Some((p, q)) => (p, q),
            None => (target, ""),
        };
        let path = path.split('#').next().unwrap_or("/");
        let protocol = format!("{}:", scheme.trim_end_matches(':').to_ascii_lowercase());
        let host = match protocol.as_str() {
            "http:" => host.strip_suffix(":80"),
            "https:" => host.strip_suffix(":443"),
            _ => None,
        }
        .unwrap_or(host);
        Url {
            protocol,
            host: host.to_ascii_lowercase(),
            pathname: normalize(path),
            search: if query.is_empty() { String::new() } else { format!("?{query}") },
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
        format!("{}//{}{}{}", self.protocol, self.host, self.pathname, self.search)
    }
    /// `url.searchParams.get(name)`.
    pub fn query(&self, name: &str) -> Option<String> {
        query_pairs(self.search.trim_start_matches('?')).into_iter().find(|(k, _)| k == name).map(|(_, v)| v)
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
fn normalize(path: &str) -> String {
    let path = if path.starts_with('/') { path.to_string() } else { format!("/{path}") };
    if !path.contains('.') && !path.contains("%2e") && !path.contains("%2E") {
        return path;
    }
    let mut out: Vec<&str> = Vec::new();
    let segs: Vec<&str> = path[1..].split('/').collect();
    let last = segs.len() - 1;
    let mut trailing = false;
    for (i, seg) in segs.iter().enumerate() {
        let lower = seg.to_ascii_lowercase();
        match lower.as_str() {
            "." | "%2e" => trailing = i == last,
            ".." | ".%2e" | "%2e." | "%2e%2e" => {
                out.pop();
                trailing = i == last;
            }
            _ => {
                out.push(seg);
                trailing = false;
            }
        }
    }
    let mut s = format!("/{}", out.join("/"));
    if trailing && !s.ends_with('/') {
        s.push('/');
    }
    s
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
    }
}
