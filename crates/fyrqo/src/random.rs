//! Secure random bytes, for what must not be guessed (channel session ids and POST tokens): the
//! OS's CSPRNG on native targets. Wasm has none of its own: the host registers one
//! (`fyrqo-worker`: `crypto.getRandomValues`), and without it nothing random is made.

#[cfg(target_arch = "wasm32")]
static SOURCE: std::sync::OnceLock<fn(&mut [u8]) -> bool> = std::sync::OnceLock::new();

/// Registers the host's CSPRNG (Wasm hosts; native targets always use the OS's). The first one
/// registered stays.
pub fn set_source(fill: fn(&mut [u8]) -> bool) {
    #[cfg(target_arch = "wasm32")]
    let _ = SOURCE.set(fill);
    #[cfg(not(target_arch = "wasm32"))]
    let _ = fill;
}

/// Fills `buf` from a CSPRNG; `false` when there is none.
pub fn fill(buf: &mut [u8]) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        getrandom::fill(buf).is_ok()
    }
    #[cfg(target_arch = "wasm32")]
    {
        SOURCE.get().is_some_and(|f| f(buf))
    }
}

/// `bytes` random bytes as lowercase hex, or `None` without a CSPRNG.
pub fn hex(bytes: usize) -> Option<String> {
    use std::fmt::Write;
    let mut buf = vec![0u8; bytes];
    if !fill(&mut buf) {
        return None;
    }
    let mut out = String::with_capacity(bytes * 2);
    for b in buf {
        let _ = write!(out, "{b:02x}");
    }
    Some(out)
}

/// Compares two secrets in time that depends only on their lengths.
pub fn same_secret(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = u8::from(a.len() != b.len());
    for (i, x) in a.iter().enumerate() {
        diff |= x ^ b.get(i).copied().unwrap_or(0);
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hex_tokens_and_comparison() {
        let a = hex(32).unwrap();
        let b = hex(32).unwrap();
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert!(same_secret(&a, &a.clone()));
        assert!(!same_secret(&a, &b));
        assert!(!same_secret(&a, &a[..63]));
        assert!(!same_secret("", &a));
        assert!(same_secret("", ""));
    }
}
