//! The PROXY protocol (HAProxy's, versions 1 and 2): the header a layer-4 load balancer sends before the connection's
//! own bytes, naming the client it accepted (`server.proxyProtocol`, RFC 0031 §4). The same parser as
//! `fyrqo/serve`'s, checked against `crates/fyrqo/tests/fixtures/proxy-protocol.json`.

use crate::listen::ip_text;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};

/// What the bytes so far hold.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Header {
    Incomplete,
    Invalid(&'static str),
    /// A whole header, `length` bytes long. `source`: the client it names (address, port); none for a v2 `LOCAL`
    /// command (the balancer's own health check), `UNKNOWN` in v1, and families without an IP address.
    Done {
        length: usize,
        source: Option<(String, u16)>,
    },
}

/// The longest v1 header, CRLF included (the specification's bound).
const V1_MAX: usize = 107;
const V1_PREFIX: &[u8] = b"PROXY ";
const V2_SIGNATURE: &[u8] = b"\r\n\r\n\0\r\nQUIT\n";

/// Whether `bytes` starts like `prefix`, as far as either goes.
fn starts_like(bytes: &[u8], prefix: &[u8]) -> bool {
    let n = bytes.len().min(prefix.len());
    bytes[..n] == prefix[..n]
}

fn port(text: &str) -> Option<u16> {
    let ok = !text.is_empty()
        && text.len() <= 5
        && text.bytes().all(|b| b.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'));
    if ok { text.parse::<u16>().ok() } else { None }
}

/// An address from a v1 line, in the form both runtimes write it.
fn v1_address(text: &str, v6: bool) -> Option<String> {
    if v6 {
        text.parse::<Ipv6Addr>().ok().map(|ip| ip_text(&IpAddr::V6(ip)))
    } else {
        text.parse::<Ipv4Addr>().ok().map(|ip| ip.to_string())
    }
}

fn v1(bytes: &[u8]) -> Header {
    let end = bytes.len().min(V1_MAX);
    let Some(cr) = (V1_PREFIX.len()..end.saturating_sub(1)).find(|&i| bytes[i] == b'\r' && bytes[i + 1] == b'\n')
    else {
        return if bytes.len() < V1_MAX { Header::Incomplete } else { Header::Invalid("v1 header too long") };
    };
    // Latin-1, as `fyrqo/serve` reads it: every byte one character, so a stray byte can't stop the parse.
    let line: String = bytes[V1_PREFIX.len()..cr].iter().map(|&b| char::from(b)).collect();
    let length = cr + 2;
    let parts: Vec<&str> = line.split(' ').collect();
    if parts.first() == Some(&"UNKNOWN") {
        return Header::Done { length, source: None };
    }
    let [family, src, dst, sport, dport] = parts[..] else {
        return Header::Invalid("v1 header: not TCP4, TCP6 or UNKNOWN with two addresses and two ports");
    };
    if family != "TCP4" && family != "TCP6" {
        return Header::Invalid("v1 header: not TCP4, TCP6 or UNKNOWN with two addresses and two ports");
    }
    let v6 = family == "TCP6";
    let (Some(source), Some(_)) = (v1_address(src, v6), v1_address(dst, v6)) else {
        return Header::Invalid(if v6 {
            "v1 header: an address that is not TCP6"
        } else {
            "v1 header: an address that is not TCP4"
        });
    };
    match (port(sport), port(dport)) {
        (Some(p), Some(_)) => Header::Done { length, source: Some((source, p)) },
        _ => Header::Invalid("v1 header: a port that is not 0 to 65535"),
    }
}

fn v2(bytes: &[u8]) -> Header {
    if bytes.len() < 16 {
        return Header::Incomplete;
    }
    let (ver_cmd, family) = (bytes[12], bytes[13]);
    let size = usize::from(u16::from_be_bytes([bytes[14], bytes[15]]));
    if ver_cmd >> 4 != 2 {
        return Header::Invalid("v2 header: not version 2");
    }
    let command = ver_cmd & 0x0f;
    if command > 1 {
        return Header::Invalid("v2 header: a command that is neither LOCAL nor PROXY");
    }
    let length = 16 + size;
    if bytes.len() < length {
        return Header::Incomplete;
    }
    // LOCAL: the balancer's own connection; the addresses, if any, are not a client's.
    if command == 0 {
        return Header::Done { length, source: None };
    }
    let ip = family >> 4;
    if family & 0x0f > 2 || ip > 3 {
        return Header::Invalid("v2 header: an unknown address family");
    }
    if ip == 0 || ip == 3 {
        return Header::Done { length, source: None };
    }
    let width = if ip == 1 { 4 } else { 16 };
    if size < width * 2 + 4 {
        return Header::Invalid("v2 header: shorter than its addresses");
    }
    let raw = &bytes[16..16 + width];
    let address = if width == 4 {
        IpAddr::V4(Ipv4Addr::new(raw[0], raw[1], raw[2], raw[3]))
    } else {
        let mut b = [0u8; 16];
        b.copy_from_slice(raw);
        IpAddr::V6(Ipv6Addr::from(b))
    };
    let at = 16 + width * 2;
    let port = u16::from_be_bytes([bytes[at], bytes[at + 1]]);
    Header::Done { length, source: Some((ip_text(&address), port)) }
}

/// Reads a PROXY header (v1 or v2) from the start of a connection's bytes. Never panics.
pub fn parse(bytes: &[u8]) -> Header {
    if bytes.is_empty() {
        return Header::Incomplete;
    }
    if starts_like(bytes, V1_PREFIX) {
        return if bytes.len() < V1_PREFIX.len() { Header::Incomplete } else { v1(bytes) };
    }
    if starts_like(bytes, V2_SIGNATURE) {
        return if bytes.len() < V2_SIGNATURE.len() { Header::Incomplete } else { v2(bytes) };
    }
    Header::Invalid("no PROXY protocol header")
}

/// How many more bytes the header needs at least, read exactly so nothing past it is taken from the stream: one at a
/// time through a v1 line, the rest of the fixed part then the length a v2 header gives.
fn wanted(bytes: &[u8]) -> usize {
    if bytes.len() < V1_PREFIX.len() {
        return V1_PREFIX.len() - bytes.len();
    }
    if starts_like(bytes, V1_PREFIX) {
        return 1;
    }
    if bytes.len() < 16 {
        return 16 - bytes.len();
    }
    (16 + usize::from(u16::from_be_bytes([bytes[14], bytes[15]]))).saturating_sub(bytes.len()).max(1)
}

/// Reads the PROXY header off a new connection, within `timeout`, leaving the stream at the first byte after it.
/// `Ok(source)`: the client it names, if any. `Err`: why the connection is to be closed.
pub async fn read_header<S: AsyncRead + Unpin>(
    stream: &mut S,
    timeout: Duration,
) -> Result<Option<(String, u16)>, &'static str> {
    let read = async {
        let mut seen = Vec::with_capacity(V1_MAX);
        loop {
            let need = wanted(&seen);
            let start = seen.len();
            seen.resize(start + need, 0);
            stream.read_exact(&mut seen[start..]).await.map_err(|_| "the connection closed before its PROXY header")?;
            match parse(&seen) {
                Header::Incomplete => {}
                Header::Invalid(why) => return Err(why),
                Header::Done { source, .. } => return Ok(source),
            }
        }
    };
    tokio::time::timeout(timeout, read).await.unwrap_or(Err("no PROXY header in time"))
}
