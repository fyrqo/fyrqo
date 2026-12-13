//! W3C Trace Context (<https://www.w3.org/TR/trace-context/>) for `server.telemetry` (RFC 0018): the request's
//! trace comes from its `traceparent` header, or starts here. Request ids and audit events read it here, and
//! `fyrqo-server`'s spans; `fyrqo/serve` and the TS server share the same rules (`config/trace.ts`).

/// A request's place in a trace: the server span's own id, and what it belongs to.
#[derive(Clone, Debug, PartialEq)]
pub struct TraceContext {
    pub trace_id: String,
    pub span_id: String,
    /// The caller's span, from `traceparent`.
    pub parent_id: Option<String>,
    /// Whether the trace is recorded (the caller's choice, or `telemetry.sample` for a new trace).
    pub sampled: bool,
}

impl TraceContext {
    /// `traceparent` for calls this request makes to other services.
    pub fn traceparent(&self) -> String {
        format!("00-{}-{}-{}", self.trace_id, self.span_id, if self.sampled { "01" } else { "00" })
    }
}

/// Lowercase hex of `n` random bytes.
pub fn random_hex(n: usize) -> String {
    // No CSPRNG (never on the native server): zeros, which `parse_traceparent` refuses downstream.
    crate::random::hex(n).unwrap_or_else(|| "0".repeat(n * 2))
}

fn hex(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `traceparent`'s trace id, parent id and sampled flag, or `None` when it is missing or not valid.
pub fn parse_traceparent(header: Option<&str>) -> Option<(String, String, bool)> {
    let parts: Vec<&str> = header?.trim().split('-').collect();
    let (version, trace_id, parent_id, flags) = (*parts.first()?, *parts.get(1)?, *parts.get(2)?, *parts.get(3)?);
    if version.len() != 2 || version == "ff" || (version == "00" && parts.len() > 4) {
        return None;
    }
    if trace_id.len() != 32 || parent_id.len() != 16 || flags.len() != 2 {
        return None;
    }
    if !hex(version) || !hex(trace_id) || !hex(parent_id) || !hex(flags) {
        return None;
    }
    if trace_id.bytes().all(|b| b == b'0') || parent_id.bytes().all(|b| b == b'0') {
        return None;
    }
    let sampled = u8::from_str_radix(flags, 16).ok()? & 1 == 1;
    Some((trace_id.to_string(), parent_id.to_string(), sampled))
}

/// The trace for a request: continued from `traceparent`, or new and sampled at `sample` (0 to 1).
pub fn trace_for(header: Option<&str>, sample: f64) -> TraceContext {
    let parent = parse_traceparent(header);
    let sampled = match &parent {
        Some((_, _, s)) => *s,
        None => {
            sample >= 1.0 || {
                let mut b = [0u8; 4];
                crate::random::fill(&mut b);
                f64::from(u32::from_le_bytes(b)) / f64::from(u32::MAX) < sample
            }
        }
    };
    TraceContext {
        trace_id: parent.as_ref().map_or_else(|| random_hex(16), |p| p.0.clone()),
        span_id: random_hex(8),
        parent_id: parent.map(|p| p.1),
        sampled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traceparent_is_continued_when_valid_and_started_otherwise() {
        let t = trace_for(Some("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"), 0.0);
        assert_eq!(t.trace_id, "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(t.parent_id.as_deref(), Some("00f067aa0ba902b7"));
        assert!(t.sampled);
        assert_eq!(t.span_id.len(), 16);
        assert!(t.traceparent().starts_with("00-4bf92f3577b34da6a3ce929d0e0e4736-"));
        for bad in [
            "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
            "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
            "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra",
            "00-short-00f067aa0ba902b7-01",
        ] {
            assert_eq!(parse_traceparent(Some(bad)), None, "{bad}");
        }
        assert!(parse_traceparent(Some("01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00-later")).is_some());
        let fresh = trace_for(None, 0.0);
        assert_eq!(fresh.trace_id.len(), 32);
        assert!(!fresh.sampled);
        assert!(trace_for(None, 1.0).sampled);
    }
}
