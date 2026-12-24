//! Whom a limit counts a request as, for routes and channels (`countedAs` in TS).

use crate::Ctx;
use crate::spec::RateLimitKey;
use std::net::Ipv6Addr;

/// The visitor's session when the limit goes by that and they have one, else their address.
pub(crate) fn limited_by(ctx: &Ctx, key: &RateLimitKey) -> Option<String> {
    match key {
        RateLimitKey::Session => ctx.known_session_id().or_else(|| ctx.platform.client_address()),
        _ => ctx.platform.client_address(),
    }
}

/// Whom a limit counts a visitor as. `who` finds their session or address; those it can't name share one count.
/// `bits`: how many of an IPv6 address are one client.
pub(crate) fn counted_as(key: RateLimitKey, who: impl Fn(&RateLimitKey) -> Option<String>, bits: u64) -> String {
    if matches!(key, RateLimitKey::Global) {
        return "*".to_string();
    }
    let client = who(&key);
    if matches!(key, RateLimitKey::Ip) && client.is_none() {
        static MISSING: std::sync::Once = std::sync::Once::new();
        MISSING.call_once(|| {
            eprintln!(
                "[fyrqo] IP rate limit has no trusted clientAddress. Requests without an address share a counter."
            )
        });
    }
    network_of(client.unwrap_or_else(|| "?".to_string()), bits)
}

/// Whom an address is counted as: an IPv6 one as its network, the first `bits` (`2001:db8:1:2::/64`), an IPv4 one written
/// as IPv6 as that IPv4 address. Any other text is returned as it is.
fn network_of(client: String, bits: u64) -> String {
    let Ok(ip) = client.split('%').next().unwrap_or_default().parse::<Ipv6Addr>() else { return client };
    if let Some(v4) = ip.to_ipv4_mapped() {
        return v4.to_string();
    }
    let bits = u32::try_from(bits).unwrap_or(128).min(128);
    let mask = u128::MAX.checked_shl(128 - bits).unwrap_or(0);
    format!("{}/{bits}", Ipv6Addr::from(u128::from(ip) & mask))
}
