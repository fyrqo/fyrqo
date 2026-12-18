use super::{b64url, unb64url};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;
use std::sync::{Arc, PoisonError, RwLock};

fn cipher(secret: &str) -> Aes256Gcm {
    // The salt is public by design (RFC 5869, section 3.1: it separates this use of the key from any other); the
    // secret is the key from the environment. The TS runtime uses the same salt, so either opens the other's cookies.
    let hk = Hkdf::<Sha256>::new(Some(b"fyrqo/session"), secret.as_bytes());
    let mut key = [0u8; 32];
    // 32 bytes is far below HKDF-SHA256's limit (8160): this can't fail.
    let _ = hk.expand(b"aes-256-gcm", &mut key);
    Aes256Gcm::new(&key.into())
}

/// The ciphers of `secrets`, derived once: HKDF and the AES key schedule are most of the cost of opening a cookie,
/// and the keys change only with the environment. One entry, replaced when the keys rotate.
fn ciphers(secrets: &[String]) -> Arc<[Aes256Gcm]> {
    /// The secrets, and their ciphers in the same order.
    type Keys = (Vec<String>, Arc<[Aes256Gcm]>);
    static KEYS: RwLock<Option<Keys>> = RwLock::new(None);
    if let Some((known, ciphers)) = &*KEYS.read().unwrap_or_else(PoisonError::into_inner)
        && known == secrets
    {
        return ciphers.clone();
    }
    let made: Arc<[Aes256Gcm]> = secrets.iter().map(|s| cipher(s)).collect();
    *KEYS.write().unwrap_or_else(PoisonError::into_inner) = Some((secrets.to_vec(), made.clone()));
    made
}

/// Encrypts a session's JSON for the cookie `name` with the first of `secrets` (the others still open older
/// cookies); `None` without a key, or when no random bytes are available.
pub fn seal(json: &str, secrets: &[String], name: &str) -> Option<String> {
    let mut iv = [0u8; 12];
    if !crate::random::fill(&mut iv) {
        return None;
    }
    let data = ciphers(secrets)
        .first()?
        .encrypt(&Nonce::from(iv), Payload { msg: json.as_bytes(), aad: name.as_bytes() })
        .ok()?;
    let mut out = iv.to_vec();
    out.extend_from_slice(&data);
    Some(format!("v1.{}", b64url(&out)))
}

/// Decrypts a cookie value with any of `secrets`: its JSON, or `None`.
pub fn open(value: &str, secrets: &[String], name: &str) -> Option<String> {
    let bytes = unb64url(value.strip_prefix("v1.")?)?;
    if bytes.len() < 12 + 16 {
        return None;
    }
    let (iv, data) = bytes.split_at(12);
    let iv = Nonce::try_from(iv).ok()?;
    ciphers(secrets).iter().find_map(|cipher| {
        let plain = cipher.decrypt(&iv, Payload { msg: data, aad: name.as_bytes() }).ok()?;
        String::from_utf8(plain).ok()
    })
}
