//! Client address, protocol and host behind reverse proxies (RFC 7239 `Forwarded`, or
//! `X-Forwarded-*`), exactly like `@fyrqo/serve`.

use http::HeaderMap;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Forwarded {
    pub for_: Vec<String>,
    pub proto: Option<String>,
    pub host: Option<String>,
}

fn unquote(v: &str) -> &str {
    v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(v)
}

fn address(value: &str) -> String {
    let v = unquote(value.trim());
    if let Some(rest) = v.strip_prefix('[')
        && let Some((ip, _)) = rest.split_once(']')
    {
        return ip.to_string();
    }
    match v.rsplit_once(':') {
        Some((ip, port)) if !ip.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) && !port.is_empty() => {
            ip.to_string()
        }
        _ => v.to_string(),
    }
}

pub fn read_forwarded(h: &HeaderMap) -> Forwarded {
    trusted_forwarded(h, Trust::All, h.contains_key("forwarded"))
}

pub fn trusted_forwarded(h: &HeaderMap, trust: Trust, standard_family: bool) -> Forwarded {
    let pick = |n: usize| match trust {
        Trust::Hops(hops) => n.saturating_sub(hops),
        _ => 0,
    };
    // A hop can append a field line instead of adding to an existing comma list.
    let get = |k: &str| h.get_all(k).iter().filter_map(|v| v.to_str().ok()).collect::<Vec<_>>().join(",");
    if standard_family {
        let standard = get("forwarded");
        let mut out = Forwarded::default();
        let selected = pick(standard.split(',').count());
        for (index, element) in standard.split(',').enumerate() {
            let mut ip = None;
            for pair in element.split(';') {
                let Some((k, v)) = pair.split_once('=') else { continue };
                match k.trim().to_ascii_lowercase().as_str() {
                    "for" if ip.is_none() => ip = Some(address(v)),
                    "proto" if index == selected && out.proto.is_none() => {
                        out.proto = Some(unquote(v.trim()).to_ascii_lowercase())
                    }
                    "host" if index == selected && out.host.is_none() => out.host = Some(unquote(v.trim()).to_string()),
                    _ => {}
                }
            }
            if let Some(ip) = ip {
                out.for_.push(ip);
            } else if index == selected {
                out.for_.clear();
            }
        }
        return out;
    }
    let first = |k: &str| {
        let list = get(k);
        list.split(',').nth(pick(list.split(',').count())).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
    };
    Forwarded {
        for_: get("x-forwarded-for").split(',').map(str::trim).filter(|s| !s.is_empty()).map(address).collect(),
        proto: first("x-forwarded-proto").map(|p| p.to_ascii_lowercase()),
        host: first("x-forwarded-host"),
    }
}

/// `true` trusts the leftmost address; `n` trusts `n` proxies (spoof-resistant).
pub fn client_address(f: &Forwarded, socket: Option<&str>, trust: Trust) -> Option<String> {
    match trust {
        Trust::None => socket.map(str::to_string),
        _ if f.for_.is_empty() => socket.map(str::to_string),
        Trust::All => f.for_.first().cloned(),
        Trust::Hops(n) => {
            let mut chain: Vec<Option<String>> = f.for_.iter().cloned().map(Some).collect();
            chain.push(socket.map(str::to_string));
            let i = chain.len().saturating_sub(1).saturating_sub(n);
            chain.get(i).cloned().flatten()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trust {
    None,
    All,
    Hops(usize),
}

impl Trust {
    pub fn from_option(v: Option<&serde_json::Value>) -> Trust {
        match v {
            Some(serde_json::Value::Bool(true)) => Trust::All,
            Some(serde_json::Value::Number(n)) => match n.as_u64() {
                Some(0) | None => Trust::None,
                Some(n) => Trust::Hops(usize::try_from(n).unwrap_or(usize::MAX)),
            },
            _ => Trust::None,
        }
    }
}

/// Whether a `Host` or forwarded host is one: a name or IPv4 address, or a bracketed IPv6
/// address, with an optional port, and nothing else (no path, user info or spaces). The same
/// pattern as `@fyrqo/serve`'s `validHost`.
pub fn valid_host(h: &str) -> bool {
    let (name_ok, rest) = match h.strip_prefix('[') {
        Some(v6) => match v6.split_once(']') {
            Some((ip, rest)) => {
                (!ip.is_empty() && ip.bytes().all(|b| b.is_ascii_hexdigit() || b":.".contains(&b)), rest)
            }
            None => return false,
        },
        None => {
            let (name, rest) = h.split_at(h.find(':').unwrap_or(h.len()));
            (!name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)), rest)
        }
    };
    let port_ok = rest.is_empty()
        || rest.strip_prefix(':').is_some_and(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()));
    name_ok && port_ok
}

#[cfg(test)]
mod tests {
    use super::*;
    fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(http::HeaderName::from_bytes(k.as_bytes()).unwrap(), v.parse().unwrap());
        }
        h
    }
    #[test]
    fn appended_proxy_lines_keep_their_order() {
        for (field, prefix) in [("forwarded", "for="), ("x-forwarded-for", "")] {
            let mut fields = HeaderMap::new();
            for ip in ["192.0.2.1", "203.0.113.2"] {
                fields.append(field, format!("{prefix}{ip}").parse().unwrap());
            }
            let chain = read_forwarded(&fields);
            assert_eq!(chain.for_, ["192.0.2.1", "203.0.113.2"]);
            assert_eq!(client_address(&chain, Some("127.0.0.1"), Trust::Hops(1)).as_deref(), Some("203.0.113.2"));
        }
    }
    #[test]
    fn forwarded_like_the_ts_server() {
        let f = read_forwarded(&headers(&[(
            "forwarded",
            "for=192.0.2.60:4711;proto=HTTPS;host=\"app.example\", for=\"[2001:db8::1]:80\", for=10.0.0.1, bad",
        )]));
        assert_eq!(f.for_, ["192.0.2.60", "2001:db8::1", "10.0.0.1"]);
        assert_eq!(f.proto.as_deref(), Some("https"));
        assert_eq!(f.host.as_deref(), Some("app.example"));
        let x = read_forwarded(&headers(&[
            ("x-forwarded-for", "203.0.113.1, 10.0.0.2"),
            ("x-forwarded-proto", "https, http"),
            ("x-forwarded-host", "a.example"),
        ]));
        assert_eq!(
            x,
            Forwarded {
                for_: vec!["203.0.113.1".into(), "10.0.0.2".into()],
                proto: Some("https".into()),
                host: Some("a.example".into())
            }
        );
        let f = Forwarded {
            for_: vec!["6.6.6.6".into(), "203.0.113.1".into(), "10.0.0.2".into()],
            proto: None,
            host: None,
        };
        assert_eq!(client_address(&f, Some("127.0.0.1"), Trust::None).as_deref(), Some("127.0.0.1"));
        assert_eq!(client_address(&f, Some("127.0.0.1"), Trust::All).as_deref(), Some("6.6.6.6"));
        assert_eq!(client_address(&f, Some("127.0.0.1"), Trust::Hops(1)).as_deref(), Some("10.0.0.2"));
        assert_eq!(client_address(&f, Some("127.0.0.1"), Trust::Hops(2)).as_deref(), Some("203.0.113.1"));
        assert_eq!(client_address(&f, Some("127.0.0.1"), Trust::Hops(99)).as_deref(), Some("6.6.6.6"));
        assert!(valid_host("app.example:8080") && valid_host("[::1]:80") && !valid_host("a b/c") && !valid_host("x:"));
        for bad in ["[::1]/admin?", "x/admin?", "a@b", "[::1]x", "[]", "x:123456", "x:1:2", "", "[::1]:"] {
            assert!(!valid_host(bad), "{bad}");
        }
        assert!(valid_host("[2001:db8::1]") && valid_host("10.0.0.1:443") && valid_host("my_host.local"));
    }
}
