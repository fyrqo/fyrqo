//! What a certificate says (RFC 0031 §4): a client certificate's subject, alternative names, fingerprint and expiry
//! (`ctx.tls.peer`), and a kept self-signed certificate's names and expiry. A small DER reader, the same as
//! `fyrqo/serve`'s; `crates/fyrqo/tests/fixtures/x509-peers.json` keeps the two readings equal.

use crate::listen::ip_text;
use fyrqo::spec::TlsPeer;
use sha2::{Digest, Sha256};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// One DER element: its tag, its content, and the whole of it (tag and length included).
#[derive(Clone, Copy)]
struct Element<'a> {
    tag: u8,
    body: &'a [u8],
    whole: &'a [u8],
}

/// The element at the start of `bytes`, and what follows it.
fn read(bytes: &[u8]) -> Option<(Element<'_>, &[u8])> {
    let (&tag, rest) = bytes.split_first()?;
    let (&first, rest) = rest.split_first()?;
    let (size, rest) = if first & 0x80 == 0 {
        (usize::from(first), rest)
    } else {
        let count = usize::from(first & 0x7f);
        if count == 0 || count > 4 || rest.len() < count {
            return None;
        }
        (rest[..count].iter().fold(0usize, |n, &b| n * 256 + usize::from(b)), &rest[count..])
    };
    if rest.len() < size {
        return None;
    }
    let head = bytes.len() - rest.len();
    Some((Element { tag, body: &rest[..size], whole: &bytes[..head + size] }, &rest[size..]))
}

/// The elements inside a constructed one, in order.
fn children(e: Element<'_>) -> Option<Vec<Element<'_>>> {
    let mut out = Vec::new();
    let mut rest = e.body;
    while !rest.is_empty() {
        let (child, next) = read(rest)?;
        out.push(child);
        rest = next;
    }
    Some(out)
}

/// An OBJECT IDENTIFIER's content in its dotted form.
fn oid_text(body: &[u8]) -> String {
    let mut ids = Vec::new();
    let mut value = 0u64;
    for &b in body {
        value = value.saturating_mul(128) + u64::from(b & 0x7f);
        if b & 0x80 == 0 {
            ids.push(value);
            value = 0;
        }
    }
    let first = ids.first().copied().unwrap_or(0);
    let top = (first / 40).min(2);
    let mut arcs = vec![top, first - top * 40];
    arcs.extend(ids.iter().skip(1));
    arcs.iter().map(u64::to_string).collect::<Vec<_>>().join(".")
}

/// The attribute types RFC 4514 §3 names; any other is written as its dotted OID with a `#hex` value.
fn short_name(oid: &str) -> Option<&'static str> {
    Some(match oid {
        "2.5.4.3" => "CN",
        "2.5.4.7" => "L",
        "2.5.4.8" => "ST",
        "2.5.4.10" => "O",
        "2.5.4.11" => "OU",
        "2.5.4.6" => "C",
        "2.5.4.9" => "STREET",
        "0.9.2342.19200300.100.1.25" => "DC",
        "0.9.2342.19200300.100.1.1" => "UID",
        _ => return None,
    })
}

const SUBJECT_ALT_NAME: &str = "2.5.29.17";

struct Parts<'a> {
    subject: Element<'a>,
    not_after: Element<'a>,
    extensions: Vec<Element<'a>>,
}

fn parts(der: &[u8]) -> Option<Parts<'_>> {
    let (cert, _) = read(der)?;
    let tbs = *children(cert)?.first()?;
    let fields = children(tbs)?;
    // `[0]` version is optional; after it: serial, signature, issuer, validity, subject, key, then `[1]` `[2]` `[3]`.
    let base = usize::from(fields.first()?.tag == 0xa0);
    let validity = *fields.get(base + 3)?;
    let subject = *fields.get(base + 4)?;
    let not_after = *children(validity)?.get(1)?;
    let extensions = match fields.iter().skip(base + 6).find(|f| f.tag == 0xa3) {
        Some(ext) => children(*children(*ext)?.first()?)?,
        None => Vec::new(),
    };
    Some(Parts { subject, not_after, extensions })
}

/// UTCTime or GeneralizedTime as `YYYY-MM-DDTHH:MM:SSZ`.
fn iso_time(e: Element<'_>) -> String {
    let t = String::from_utf8_lossy(e.body);
    let full = if e.tag == 0x17 {
        let century = if t.get(..2).and_then(|y| y.parse::<u8>().ok()).unwrap_or(0) < 50 { "20" } else { "19" };
        format!("{century}{t}")
    } else {
        t.into_owned()
    };
    let d = |a: usize, b: usize| full.get(a..b).unwrap_or("00");
    format!("{}-{}-{}T{}:{}:{}Z", d(0, 4), d(4, 6), d(6, 8), d(8, 10), d(10, 12), d(12, 14))
}

/// RFC 4514 §2.4: the characters a value escapes, and a space or `#` at its start and a space at its end.
fn escape_value(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    for c in v.chars() {
        match c {
            '"' | '+' | ',' | ';' | '<' | '>' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '\0' => out.push_str("\\00"),
            _ => out.push(c),
        }
    }
    if out.starts_with(' ') || out.starts_with('#') {
        out.insert(0, '\\');
    }
    if out.len() > 1 && out.ends_with(' ') {
        out.pop();
        out.push_str("\\ ");
    }
    out
}

/// A directory string's text: UTF8String, PrintableString, IA5String, TeletexString (Latin-1), BMPString.
fn string_value(e: Element<'_>) -> Option<String> {
    match e.tag {
        0x0c | 0x13 | 0x16 => Some(String::from_utf8_lossy(e.body).into_owned()),
        0x14 => Some(e.body.iter().map(|&b| char::from(b)).collect()),
        0x1e => Some(String::from_utf16_lossy(
            &e.body.as_chunks::<2>().0.iter().map(|p| u16::from_be_bytes(*p)).collect::<Vec<_>>(),
        )),
        _ => None,
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A Name as RFC 4514 writes it: the last RDN first, `,` between them, `+` inside one.
fn name_text(name: Element<'_>) -> Option<String> {
    let mut rdns = Vec::new();
    for rdn in children(name)? {
        let mut atvs = Vec::new();
        for atv in children(rdn)? {
            let pair = children(atv)?;
            let (Some(kind), Some(value)) = (pair.first(), pair.get(1)) else { continue };
            let id = oid_text(kind.body);
            atvs.push(match (short_name(&id), string_value(*value)) {
                (Some(short), Some(text)) => format!("{short}={}", escape_value(&text)),
                // The value's whole DER, as hex: RFC 4514's form for a type without a short name.
                (short, _) => format!("{}=#{}", short.map_or(id.clone(), str::to_string), hex(value.whole)),
            });
        }
        rdns.push(atvs.join("+"));
    }
    rdns.reverse();
    Some(rdns.join(","))
}

fn ip_of(bytes: &[u8]) -> Option<String> {
    let ip = match bytes.len() {
        4 => IpAddr::V4(Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3])),
        16 => {
            let mut b = [0u8; 16];
            b.copy_from_slice(bytes);
            IpAddr::V6(Ipv6Addr::from(b))
        }
        _ => return None,
    };
    Some(ip_text(&ip))
}

/// The subject alternative names: `DNS:`, `IP:`, `email:` and `URI:` entries, in order; others are left out.
fn sans(extensions: &[Element<'_>]) -> Vec<String> {
    for ext in extensions {
        let Some(fields) = children(*ext) else { continue };
        let Some(id) = fields.first() else { continue };
        if oid_text(id.body) != SUBJECT_ALT_NAME {
            continue;
        }
        let Some(names) = fields.last().and_then(|v| read(v.body)).and_then(|(seq, _)| children(seq)) else {
            return Vec::new();
        };
        return names
            .iter()
            .filter_map(|g| {
                let text = || String::from_utf8_lossy(g.body).into_owned();
                match g.tag {
                    0x82 => Some(format!("DNS:{}", text())),
                    0x81 => Some(format!("email:{}", text())),
                    0x86 => Some(format!("URI:{}", text())),
                    0x87 => ip_of(g.body).map(|ip| format!("IP:{ip}")),
                    _ => None,
                }
            })
            .collect();
    }
    Vec::new()
}

/// What a certificate says of itself: when it expires (`YYYY-MM-DDTHH:MM:SSZ`), and the DNS names (lowercase) and
/// addresses it covers.
pub fn certificate_facts(der: &[u8]) -> Option<(String, Vec<String>)> {
    let p = parts(der)?;
    let names = sans(&p.extensions)
        .into_iter()
        .filter_map(|s| {
            s.strip_prefix("DNS:").map(str::to_ascii_lowercase).or_else(|| s.strip_prefix("IP:").map(str::to_string))
        })
        .collect();
    Some((iso_time(p.not_after), names))
}

/// `ctx.tls.peer` for a client certificate (DER); `None` for bytes that are not one.
pub fn peer_of(der: &[u8]) -> Option<TlsPeer> {
    let p = parts(der)?;
    let fingerprint = Sha256::digest(der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":");
    Some(TlsPeer {
        subject: name_text(p.subject)?,
        sans: sans(&p.extensions),
        fingerprint256: fingerprint,
        not_after: iso_time(p.not_after),
    })
}
