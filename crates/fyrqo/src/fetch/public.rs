//! Which addresses `fetchPublic` may reach (RFC 0045 §9). `packages/fyrqo/src/server/public-address.ts` says the same in
//! TypeScript, from the same list, and both are held to `crates/fyrqo/tests/fixtures/addresses.txt`.

use super::type_error;
use crate::defaults::{NAT64_PREFIX, NOT_PUBLIC};
use crate::{Error, Result};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::LazyLock;

/// What a host answers when a name has an address that is not public: nothing was sent.
pub const REFUSED: &str = "the address is not public";

/// What a host without a way to do it answers ([`Platform::fetch_public`](crate::Platform::fetch_public)'s default).
pub const NO_PUBLIC_CLIENT: &str = "this host cannot connect to an address that was checked";

struct Range {
    /// The first address, as a number that starts at the highest bit, and how many bits of it count.
    start: u128,
    bits: u32,
    v4: bool,
}

/// An address as a number that starts at the highest bit, so ranges of both kinds compare alike.
fn number(ip: IpAddr) -> u128 {
    match ip {
        IpAddr::V4(ip) => u128::from(ip.to_bits()) << 96,
        IpAddr::V6(ip) => ip.to_bits(),
    }
}

impl Range {
    fn new(cidr: &str) -> Range {
        let (address, bits) = cidr.split_once('/').expect("a range has a length");
        let address: IpAddr = address.parse().expect("a range starts with an address");
        Range { start: number(address), bits: bits.parse().expect("a length is a number"), v4: address.is_ipv4() }
    }

    fn has(&self, ip: IpAddr) -> bool {
        ip.is_ipv4() == self.v4 && (number(ip) ^ self.start).checked_shr(128 - self.bits).unwrap_or(0) == 0
    }
}

static REFUSED_RANGES: LazyLock<Vec<Range>> = LazyLock::new(|| NOT_PUBLIC.iter().map(|r| Range::new(r)).collect());
static NAT64: LazyLock<Range> = LazyLock::new(|| Range::new(NAT64_PREFIX));

/// Whether this is an address that anybody on the internet can have a server at.
pub fn is_public(ip: IpAddr) -> bool {
    let ip = match ip {
        // The last 32 bits are the IPv4 address that a network without IPv4 leads to.
        IpAddr::V6(v6) if NAT64.has(ip) => {
            let [.., a, b, c, d] = v6.octets();
            IpAddr::V4(Ipv4Addr::new(a, b, c, d))
        }
        ip => ip,
    };
    !REFUSED_RANGES.iter().any(|range| range.has(ip))
}

/// Whether what the URL says by itself may be public: its address is, or it has a name to look up that is not this
/// machine's own (RFC 6761).
pub fn may_be_public(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Ipv4(ip)) => is_public(ip.into()),
        Some(url::Host::Ipv6(ip)) => is_public(ip.into()),
        Some(url::Host::Domain(name)) => {
            let name = name.strip_suffix('.').unwrap_or(name);
            name != "localhost" && !name.ends_with(".localhost")
        }
        None => false,
    }
}

pub(super) fn refused(url: &url::Url) -> Error {
    type_error(format!("fetchPublic: {} does not lead to a public address", url.host_str().unwrap_or("")))
}

pub(super) fn check(url: &url::Url) -> Result<()> {
    if may_be_public(url) { Ok(()) } else { Err(refused(url)) }
}
