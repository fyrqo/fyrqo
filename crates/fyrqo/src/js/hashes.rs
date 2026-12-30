//! `createHash('sha256').update(text).digest('hex')` and `createHmac`, of texts.

use super::{Value, thrown};
use hmac::{Hmac, KeyInit, Mac};
use sha2::digest::Output;
use sha2::{Digest, Sha256, Sha512};

#[derive(Clone, Copy)]
pub enum Hash {
    Sha256,
    Sha512,
}

/// How the bytes are written.
#[derive(Clone, Copy)]
pub enum As {
    Hex,
    Base64,
    Base64Url,
}

/// The digest of the texts one after the other; with a `key`, the HMAC of them.
///
/// # Errors
/// A `TypeError` for what is no text.
pub fn digest(hash: Hash, key: Option<&Value>, parts: &[Value], shown: As) -> crate::Result<Value> {
    let texts = parts.iter().map(|part| text(part, "data")).collect::<crate::Result<Vec<_>>>()?;
    let key = key.map(|key| text(key, "key")).transpose()?;
    Ok(Value::str(match hash {
        Hash::Sha256 => match key {
            Some(key) => show(&sealed::<Hmac<Sha256>>(key, &texts), shown),
            None => show(&plain::<Sha256>(&texts), shown),
        },
        Hash::Sha512 => match key {
            Some(key) => show(&sealed::<Hmac<Sha512>>(key, &texts), shown),
            None => show(&plain::<Sha512>(&texts), shown),
        },
    }))
}

fn text<'a>(value: &'a Value, what: &str) -> crate::Result<&'a str> {
    match value {
        Value::String(text) => Ok(text),
        _ => Err(thrown("TypeError", format!("The \"{what}\" argument must be a text in compiled code"))),
    }
}

fn plain<D: Digest>(texts: &[&str]) -> Output<D> {
    let mut hash = D::new();
    for text in texts {
        hash.update(text.as_bytes());
    }
    hash.finalize()
}

fn sealed<M: Mac + KeyInit>(key: &str, texts: &[&str]) -> Output<M> {
    // HMAC takes a key of any length.
    let mut mac = <M as KeyInit>::new_from_slice(key.as_bytes()).unwrap_or_else(|_| unreachable!());
    for text in texts {
        mac.update(text.as_bytes());
    }
    mac.finalize().into_bytes()
}

fn show(bytes: &[u8], shown: As) -> String {
    match shown {
        As::Hex => bytes
            .iter()
            .flat_map(|byte| [byte >> 4, byte & 15])
            .map(|half| char::from(b"0123456789abcdef"[usize::from(half)]))
            .collect(),
        As::Base64 => crate::webhooks::base64(bytes),
        As::Base64Url => crate::session::b64url(bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(hash: Hash, key: Option<&str>, parts: &[&str], shown: As) -> String {
        let parts: Vec<_> = parts.iter().map(|part| Value::str(*part)).collect();
        digest(hash, key.map(Value::str).as_ref(), &parts, shown).unwrap().to_js_string()
    }

    #[test]
    fn a_text_has_its_digest() {
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(of(Hash::Sha256, None, &["a", "bc"], As::Hex), abc);
        assert_eq!(of(Hash::Sha256, None, &["abc"], As::Base64), "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=");
        assert_eq!(of(Hash::Sha256, None, &["abc"], As::Base64Url), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
        assert!(of(Hash::Sha512, None, &["abc"], As::Hex).starts_with("ddaf35a193617abacc417349ae204131"));
        // RFC 4231, test case 2.
        let sealed = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
        assert_eq!(of(Hash::Sha256, Some("Jefe"), &["what do ya want ", "for nothing?"], As::Hex), sealed);
        assert!(digest(Hash::Sha256, None, &[Value::Null], As::Hex).is_err());
    }
}
