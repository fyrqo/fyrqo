//! Where the server listens (RFC 0031 §4): `server.listen`'s addresses, or `port` and `host`, as `fyrqo/serve` reads
//! them (`packages/fyrqo/src/serve/listen.ts`); `crates/fyrqo/tests/fixtures/listen-addresses.json` holds the cases
//! both check.

use std::net::{IpAddr, Ipv6Addr};

/// One address: a TCP host and port, or a Unix socket's path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Address {
    Tcp {
        host: String,
        port: u16,
        /// IPv6 only: set when the list has an IPv4 address on the same port, so both can open.
        v6_only: bool,
    },
    Unix(String),
}

impl std::fmt::Display for Address {
    /// As it was written: `[::1]:3000`, `unix:/run/app.sock`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Address::Unix(path) => write!(f, "unix:{path}"),
            Address::Tcp { host, port, .. } if host.contains(':') => write!(f, "[{host}]:{port}"),
            Address::Tcp { host, port, .. } => write!(f, "{host}:{port}"),
        }
    }
}

/// An IPv6 address in RFC 5952's form, as `fyrqo/serve` writes it: lowercase hex groups, the first longest run of
/// two or more zero groups as `::` (never a dotted IPv4 tail, which `Ipv6Addr`'s `Display` writes for some).
pub fn ipv6_text(ip: &Ipv6Addr) -> String {
    let groups = ip.segments();
    let (mut best, mut best_len, mut i) = (usize::MAX, 1, 0);
    while i < 8 {
        let mut j = i;
        while j < 8 && groups[j] == 0 {
            j += 1;
        }
        if j - i > best_len {
            (best, best_len) = (i, j - i);
        }
        i = if j == i { i + 1 } else { j };
    }
    let hex = |gs: &[u16]| gs.iter().map(|g| format!("{g:x}")).collect::<Vec<_>>().join(":");
    if best == usize::MAX {
        return hex(&groups);
    }
    format!("{}::{}", hex(&groups[..best]), hex(&groups[best + best_len..]))
}

/// An address as both runtimes write it: IPv4 dotted, IPv6 per [`ipv6_text`].
pub fn ip_text(ip: &IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => ipv6_text(v6),
    }
}

/// A name as a certificate holds it: the canonical address for an IP, the name in lowercase otherwise.
pub fn canonical_name(name: &str) -> String {
    match name.parse::<IpAddr>() {
        Ok(ip) => ip_text(&ip),
        Err(_) => name.to_ascii_lowercase(),
    }
}

fn is_name(host: &str) -> bool {
    let b = host.as_bytes();
    !b.is_empty()
        && b[0].is_ascii_alphanumeric()
        && b[b.len() - 1].is_ascii_alphanumeric()
        && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'.' || *c == b'-')
}

fn is_port(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 5
        && text.bytes().all(|b| b.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'))
        && text.parse::<u32>().is_ok_and(|p| p <= 65_535)
}

/// `host:port`, `[ipv6]:port` or `unix:/path`. An error names the address and what is wrong with it.
pub fn parse_address(text: &str) -> Result<Address, String> {
    let bad = |why: &str| format!("[fyrqo] server.listen: \"{text}\" {why}");
    if let Some(path) = text.strip_prefix("unix:") {
        return if path.is_empty() { Err(bad("has no socket path")) } else { Ok(Address::Unix(path.to_string())) };
    }
    let Some((host, port)) = text.rsplit_once(':') else {
        return Err(bad("has no port (`host:port`, `[ipv6]:port` or `unix:/path`)"));
    };
    if !is_port(port) {
        return Err(bad("has a port outside 0 to 65535"));
    }
    let host = if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        match inner.parse::<Ipv6Addr>() {
            Ok(ip) => ipv6_text(&ip),
            Err(_) => return Err(bad("is not an IPv6 address in brackets")),
        }
    } else if host.contains(':') {
        return Err(bad("is IPv6 without brackets (`[::1]:3000`)"));
    } else if !is_name(host) {
        return Err(bad("has no host name or address before the port"));
    } else {
        canonical_name(host)
    };
    Ok(Address::Tcp { host, port: port.parse().unwrap_or(0), v6_only: false })
}

/// What decides the addresses: the deploy-time values, then the config.
pub struct Inputs<'a> {
    /// `--port` / `PORT` and `--host` / `HOST`, when given.
    pub deploy_port: Option<u16>,
    pub deploy_host: Option<String>,
    pub listen: Option<&'a [String]>,
    pub port: Option<u16>,
    pub host: Option<&'a str>,
}

/// The addresses to open, and what to say about the precedence. `--port`/`--host` (or `PORT`/`HOST`) win; without
/// them, `server.listen` replaces `server.port` and `server.host`; without it, `port` and `host` are the one address.
pub fn addresses(inputs: &Inputs<'_>) -> Result<(Vec<Address>, Vec<String>), String> {
    let mut notes = Vec::new();
    let deployed = inputs.deploy_port.is_some() || inputs.deploy_host.is_some();
    let listed = inputs.listen.filter(|l| !l.is_empty());
    let list = match listed {
        Some(listen) if !deployed => {
            if inputs.port.is_some() || inputs.host.is_some() {
                notes.push("[fyrqo] server.listen is set: server.port and server.host are not used".to_string());
            }
            listen.iter().map(|a| parse_address(a)).collect::<Result<Vec<_>, _>>()?
        }
        _ => {
            if listed.is_some() {
                notes.push("[fyrqo] --port / --host (or PORT / HOST) are set: they replace server.listen".to_string());
            }
            let host = inputs
                .deploy_host
                .clone()
                .or_else(|| inputs.host.map(str::to_string))
                .unwrap_or_else(|| fyrqo::defaults::SERVER_HOST.to_string());
            let port = inputs
                .deploy_port
                .or(inputs.port)
                .unwrap_or(u16::try_from(fyrqo::defaults::SERVER_PORT).unwrap_or(3000));
            let host = if host.contains(':') { format!("[{host}]") } else { host };
            vec![parse_address(&format!("{host}:{port}"))?]
        }
    };
    // `[::]:3000` next to `0.0.0.0:3000`: the IPv6 socket takes IPv6 only, or the second bind finds the port taken.
    let v4_ports: Vec<u16> = list
        .iter()
        .filter_map(|a| match a {
            Address::Tcp { host, port, .. } if !host.contains(':') && *port != 0 => Some(*port),
            _ => None,
        })
        .collect();
    let list = list
        .into_iter()
        .map(|a| match a {
            Address::Tcp { host, port, .. } if host.contains(':') && v4_ports.contains(&port) => {
                Address::Tcp { host, port, v6_only: true }
            }
            other => other,
        })
        .collect();
    Ok((list, notes))
}

/// The names a self-signed certificate covers: `localhost`, `127.0.0.1`, `::1`, then every listen address's host that
/// names one host, each once, canonical.
pub fn certificate_names(list: &[Address]) -> Vec<String> {
    let mut out: Vec<String> = ["localhost", "127.0.0.1", "::1"].map(String::from).to_vec();
    for a in list {
        if let Address::Tcp { host, .. } = a {
            let c = canonical_name(host);
            if c != "0.0.0.0" && c != "::" && !out.contains(&c) {
                out.push(c);
            }
        }
    }
    out
}
